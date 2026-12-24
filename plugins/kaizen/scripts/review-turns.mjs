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
import { defaultBranch } from './lib.mjs';
import { currentBranch, findingsOf, isSkillMark, pendingReview, recordOf, recordReview, setPendingReview, snapshotOf, verdictOf } from './review-state.mjs';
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

// The Stop hook's list of what is in flight, beside the transcript's. Not listed = over, unless its notification is
// queued (a turn is about to start from it), or the list has ids the transcript has never seen (the two may not
// speak of the same ids: the transcript decides). No list: the transcript decides.
function flight({ launches, notices }, tasks) {
  const ended = (l, delivered) => notices.find((n) => n.delivered === delivered && ends(n, l, launches));
  const running = Array.isArray(tasks) ? tasks.filter((t) => t && !OVER.test(String(t.status || ''))) : null;
  const unknown = (running || []).filter((t) => !launches.some((l) => l.task === String(t.id)));
  const listed = new Set((running || []).map((t) => String(t.id)));
  return {
    unknown,
    notice: (l) => ended(l, true),
    runs: (l) => !ended(l, true) && (!running || unknown.length > 0 || listed.has(l.task) || Boolean(ended(l, false))),
  };
}

// Does work launched since `since` still run? An agent only the list knows counts: the transcript may be written late.
function stillRunning(work, since, tasks) {
  const f = flight(work, tasks);
  return work.launches.some((l) => !(l.time < since) && f.runs(l)) || f.unknown.some((t) => /^(subagent|workflow)$/.test(String(t.type)));
}

// --- Settling ----------------------------------------------------------------------------------------------------

// The session's marked reviews, recorded when they are over. `turnOver`: called at the end of a turn, `message` being
// its last answer when the hook input gives it.
export function settleReview(root, { session = null, transcript = null, tasks = null, message = null, turnOver = false } = {}) {
  const mark = pendingReview(root, session);
  if (!mark) return;
  const entries = transcript ? readTranscript(transcript) : [];
  const ctx = { root, session, entries, work: backgroundWork(entries), tasks, message, turnOver, branch: currentBranch(root) };
  let left = mark;
  if (mark.agents) left = { ...left, agents: mark.agents.map((a) => settleAgent(ctx, a)).filter(Boolean) };
  if (isSkillMark(mark)) left = settleSkill(ctx, left);
  if (!isSkillMark(left) && !left.agents?.length) left = null;
  if (JSON.stringify(left) !== JSON.stringify(mark)) setPendingReview(root, left);
}

const MILDEST_FIRST = ['ready', 'unread', 'concerns', 'blocked'];
const milder = (a, b) => MILDEST_FIRST.indexOf(a) < MILDEST_FIRST.indexOf(b);

// A review recorded since `snapshot` was taken stands against the one that read it: on the same tree, unless this one
// found worse; on another tree, when it started later (it read newer code).
function outdated(snapshot, verdict, rec) {
  const since = Date.parse(snapshot.at);
  if (!rec || !(Date.parse(rec.at) > since)) return false;
  return rec.tree === snapshot.tree ? milder(verdict, rec.verdict) : Date.parse(rec.launched || rec.at) > since;
}

// A persona launched in the background: its review is the report its notification carries, for the code it was
// launched on. Returns what is still awaited: null once recorded or failed; `gone` when nothing runs any more and no
// notification came (it holds nothing, but a late one is still read).
function settleAgent({ root, session, work, tasks, turnOver, branch }, a) {
  const f = flight(work, tasks);
  const launch = { task: a.task, call: a.call, at: -1 };
  const notice = f.notice(launch);
  if (!notice) return turnOver ? { ...a, gone: !f.runs(launch) } : a;
  if (a.snapshot.branch !== branch) return a; // kept for the return to its own branch
  if (notice.status !== 'completed') return null;
  const text = notice.result || '';
  const verdict = verdictOf(text);
  if (!outdated(a.snapshot, verdict, recordOf(root))) {
    recordReview(root, { verdict, findings: findingsOf(text), source: 'code-reviewer', session, model: a.model, snapshot: a.snapshot, launched: a.snapshot.at });
  }
  return null;
}

// The review skill: its review is the message that ends it. Returns what is left of the mark.
function settleSkill({ root, session, entries, work, tasks, message, turnOver, branch }, mark) {
  const over = { ...mark, source: 'code-reviewer' }; // only its awaited personas, if any
  const record = ({ verdict, findings, model }, snapshot, frozen) => {
    const rec = recordOf(root);
    // A persona launched before the skill, back since: the skill did not order it, its worse verdict stands.
    const before = rec?.launched && Date.parse(rec.launched) < Date.parse(mark.at) && outdated({ ...snapshot, at: mark.at }, verdict, rec) && rec.tree === snapshot.tree;
    if (!before && !(frozen && outdated(snapshot, verdict, rec))) recordReview(root, { verdict, findings, source: mark.source, session, model, snapshot });
  };
  const now = () => ({ ...snapshotOf(root), at: new Date().toISOString() });
  if (mark.result) {
    if (branch !== mark.snapshot.branch) return mark;
    record(mark.result, mark.snapshot, true);
    return over;
  }
  if (!turnOver) return mark;
  // The branch changed since the skill was loaded: which one did it read? Neither is approved. From the default
  // branch, which has no review of its own, it went to the one it reviews.
  if (!mark.snapshot && mark.branch && mark.branch !== branch && mark.branch !== defaultBranch(root)) {
    if (!mark.elsewhere) recordReview(root, { verdict: 'unread', source: mark.source, session });
    return { ...mark, elsewhere: true };
  }
  if (stillRunning(work, Date.parse(mark.at), tasks)) {
    // What is edited from now on was not read by the review.
    return mark.snapshot ? mark : { ...mark, snapshot: now() };
  }
  const last = lastAnswer(entries);
  const text = typeof message === 'string' && message.trim() ? message : last.text;
  // Recorded unread already: only a verdict given in words replaces it, on the branch it was given for.
  if (mark.unread && (branch !== mark.snapshot.branch || !['approve', 'changes'].includes(statedVerdict(text)))) return mark;
  const result = { verdict: verdictOf(text), findings: findingsOf(text), model: last.model };
  // Over, but on another branch by now: recorded at the return to its own.
  if (mark.snapshot && mark.snapshot.branch !== branch) return { ...mark, result };
  const snapshot = mark.snapshot || now();
  record(result, snapshot, Boolean(mark.snapshot));
  return result.verdict === 'unread' ? { ...mark, unread: true, snapshot: { ...snapshot, at: new Date().toISOString() } } : over;
}
