// Kaizen — when a review is over, and which message is the review (1.7.1).
//
// The end of a turn is not the end of a review: when the review delegated a check to a background agent, the
// turn ends on an interim message, and the task's notification starts the turn that ends on the review. Two
// sources say what still runs, neither enough alone:
//   - the transcript: every launch (background agent, shell, agent resumed by SendMessage) and every
//     `<task-notification>`; it does not say that a task was killed without one;
//   - the Stop hook's `background_tasks`: what is in flight now; absent on an older Claude Code.
//
// `settleReview` is called by the Stop hook, and by the push gate (a persona's review can be delivered in the very
// turn that pushes). It records what is over and leaves the rest marked. Nothing is recorded from a guess.

import { readFileSync } from 'node:fs';
import { currentBranch, findingsOf, pendingReview, recordOf, recordReview, setPendingReview, snapshotOf, verdictOf } from './review-state.mjs';
import { statedVerdict } from './review-reader.mjs';

// --- The transcript --------------------------------------------------------------------------------------------

function readTranscript(file) {
  let raw = '';
  try {
    raw = readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const entries = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      // A subagent's own entries, where a version writes them in the same file, are not the session's.
      if (e && typeof e === 'object' && !e.isSidechain) entries.push(e);
    } catch {} // the line being written
  }
  return entries;
}

// Text of a tool response or of a message's content.
export const textOf = (v) => (typeof v === 'string' ? v : Array.isArray(v) ? v.map(textOf).join('\n') : v && typeof v === 'object' ? textOf(v.text ?? v.content ?? v.result ?? '') : '');

// The turn's last answer: its text and the model that wrote it (null when not said).
function lastAnswer(entries) {
  for (let i = entries.length - 1; i >= 0; i--) {
    const m = entries[i].message;
    if (entries[i].type !== 'assistant' && m?.role !== 'assistant') continue;
    const text = textOf(Array.isArray(m?.content) ? m.content.filter((c) => c.type === 'text') : m?.content);
    if (text.trim()) return { text, model: m?.model || null };
  }
  return { text: '', model: null };
}

// A tool response that announces background work instead of its result: { task } or null.
export function launchOf(response) {
  if (!response || typeof response !== 'object' || Array.isArray(response)) return null;
  const r = response;
  if (r.isAsync === true || /launched$/.test(String(r.status || ''))) return { task: r.agentId || r.taskId || null };
  const task = r.backgroundTaskId || r.resumedAgentId;
  return task ? { task } : null;
}

const NOTICE = /<task-notification>([\s\S]*?)<\/task-notification>/g;
const unescape = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

// The ended tasks a text announces. Claude Code escapes a report's `<`, `>` and `&`: it cannot close its own tag.
function noticesIn(text) {
  const t = String(text ?? '');
  if (!t.trimStart().startsWith('<task-notification>')) return [];
  return [...t.matchAll(NOTICE)].map(([, body]) => {
    const tag = (name) => new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(body)?.[1] ?? null;
    const result = tag('result');
    return { task: tag('task-id'), call: tag('tool-use-id'), status: tag('status'), result: result === null ? null : unescape(result) };
  }).filter((n) => n.status); // a progress event has no status: its task still runs
}

// Everything the transcript says of background work, in order.
function backgroundWork(entries) {
  const launches = [];
  const notices = [];
  entries.forEach((e, at) => {
    const add = (text, delivered) => notices.push(...noticesIn(text).map((n) => ({ ...n, at, delivered })));
    if (e.type === 'queue-operation' && e.operation === 'enqueue') add(textOf(e.content), false);
    else if (e.type === 'attachment' && e.attachment?.type === 'queued_command') add(textOf(e.attachment.prompt), true);
    else if (e.type === 'user') {
      const content = e.message?.content;
      const result = Array.isArray(content) ? content.find((c) => c.type === 'tool_result') : null;
      const launch = result && launchOf(e.toolUseResult);
      if (launch?.task) launches.push({ task: launch.task, call: result.tool_use_id || null, at, time: Date.parse(e.timestamp) });
      // A notification quoted by a tool (a transcript being read) is no notification.
      else if (!result) add(textOf(content), true);
    }
  });
  return { launches, notices };
}

// A notification ends the launch it names; one that names none ends its task's earlier launches.
const ends = (n, l, launches) => (n.call && l.call && launches.some((x) => x.call === n.call) ? n.call === l.call : n.task === l.task && n.at > l.at);

const OVER = /^(completed|failed|killed|stopped|cancell?ed)$/;

// The tasks launched since `since` that still run. `tasks`: the Stop hook's background_tasks (null: unknown).
function stillRunning(entries, since, tasks) {
  const { launches, notices } = backgroundWork(entries);
  const mine = launches.filter((l) => !(l.time < since));
  const over = (l, delivered) => notices.some((n) => n.delivered === delivered && ends(n, l, launches));
  const open = mine.filter((l) => !over(l, true));
  if (!Array.isArray(tasks)) return open;
  const running = tasks.filter((t) => t && !OVER.test(String(t.status || '')));
  const unknown = running.filter((t) => !launches.some((l) => l.task === String(t.id)));
  const listed = new Set(running.map((t) => String(t.id)));
  return [
    // Not listed: over, unless its notification is queued (a turn is about to start from it), or the list has ids
    // the transcript has never seen (the two may not speak of the same ids: the transcript decides).
    ...open.filter((l) => unknown.length || listed.has(l.task) || over(l, false)),
    // An agent the transcript does not show: it may be written late, so the review may have launched it.
    ...unknown.filter((t) => /^(subagent|workflow)$/.test(String(t.type))),
  ];
}

// --- Settling ----------------------------------------------------------------------------------------------------

// The session's marked review, recorded if it is over. `turnOver`: called at the end of a turn, `message` being its
// last answer when the hook input gives it.
export function settleReview(root, { session = null, transcript = null, tasks = null, message = null, turnOver = false } = {}) {
  const mark = pendingReview(root, session);
  if (!mark) return;
  if (mark.agents) return settleAgents(root, mark, transcript, session);
  if (!turnOver) return;
  const entries = transcript ? readTranscript(transcript) : [];
  if (stillRunning(entries, Date.parse(mark.at), tasks).length) {
    // What is edited from now on was not read by the review.
    if (!mark.snapshot) setPendingReview(root, { ...mark, snapshot: snapshotOf(root) });
    return;
  }
  const last = lastAnswer(entries);
  const text = typeof message === 'string' && message.trim() ? message : last.text;
  // Recorded unread already: only a verdict given in words replaces it.
  if (mark.unread && !['approve', 'changes'].includes(statedVerdict(text))) return;
  const snapshot = mark.snapshot || snapshotOf(root);
  const verdict = verdictOf(text);
  recordReview(root, { verdict, findings: findingsOf(text), source: mark.source, session, model: last.model, snapshot });
  setPendingReview(root, verdict === 'unread' ? { ...mark, snapshot, unread: true } : null);
}

// Personas launched in the background: each review is the report its notification carries, for the tree it was
// launched on. One that failed gave no review.
const MILDEST_FIRST = ['ready', 'unread', 'concerns', 'blocked'];
const milder = (a, b) => MILDEST_FIRST.indexOf(a) < MILDEST_FIRST.indexOf(b);

// A review recorded since `a` was launched stands against it: on the same tree, unless `a` found worse; on another
// one, when it started later (it read newer code).
function outdated(a, verdict, rec) {
  const since = Date.parse(a.at);
  if (!rec || !(Date.parse(rec.at) > since)) return false;
  return rec.tree === a.snapshot.tree ? milder(verdict, rec.verdict) : Date.parse(rec.launched || rec.at) > since;
}

function settleAgents(root, mark, transcript, session) {
  const { launches, notices } = backgroundWork(transcript ? readTranscript(transcript) : []);
  const branch = currentBranch(root);
  const waiting = [];
  for (const a of mark.agents) {
    const notice = notices.find((n) => n.delivered && ends(n, { task: a.task, call: a.call, at: -1 }, launches));
    // Another branch is checked out: kept for the return to its own.
    if (!notice || a.snapshot.branch !== branch) {
      waiting.push(a);
      continue;
    }
    if (notice.status !== 'completed' || !notice.result?.trim()) continue;
    const verdict = verdictOf(notice.result);
    if (outdated(a, verdict, recordOf(root))) continue;
    recordReview(root, { verdict, findings: findingsOf(notice.result), source: mark.source, session, model: a.model, snapshot: a.snapshot, launched: a.at });
  }
  if (waiting.length < mark.agents.length) setPendingReview(root, waiting.length ? { ...mark, agents: waiting } : null);
}
