#!/usr/bin/env node
// Kaizen — hooks that record what the agent cannot declare itself.
//
//   --evidence  (PostToolUse, Agent/Task/Skill): agent-skills' review. Its code-reviewer persona (`/ship`)
//               returns its review: recorded at once, verdict read from its text. Its review skill
//               (`/kaizen:review`) only loads instructions: a mark is left for --stop.
//   --stop      (Stop): the turn that loaded the review skill has ended — its last message is the review;
//               the verdict is read from it and the reviewed tree recorded.
//   --heartbeat (SessionStart): records that Claude Code runs Kaizen's hooks in this repo
//               (`hooks-seen.json`, shared state), read by `kaizen doctor`.
// Always exit 0: these hooks observe, they block nothing. Inactive outside a Kaizen repo.

import { readFileSync } from 'node:fs';

let input = {};
try {
  input = JSON.parse(readFileSync(0, 'utf8') || '{}');
} catch {}

const mode = ['heartbeat', 'stop'].find((m) => process.argv.includes(`--${m}`)) || 'evidence';

// Cheap filter before any import: this hook sees every tool call.
if (mode === 'evidence' && !/^(Agent|Task|Skill)$/.test(String(input.tool_name || ''))) process.exit(0);

// Text of a tool response or of the transcript's last assistant message.
const textOf = (v) => (typeof v === 'string' ? v : Array.isArray(v) ? v.map(textOf).join('\n') : v && typeof v === 'object' ? textOf(v.text ?? v.content ?? v.result ?? '') : '');
// The turn's last answer: its text (the review) and the model that wrote it (null when not said).
function lastAssistant(file) {
  try {
    const lines = readFileSync(file, 'utf8').trim().split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      const e = JSON.parse(lines[i]);
      if (e.type === 'assistant' || e.message?.role === 'assistant') {
        const t = textOf((e.message?.content || []).filter((c) => c.type === 'text'));
        if (t.trim()) return { text: t, model: e.message?.model || null };
      }
    }
  } catch {}
  return { text: '', model: null };
}

try {
  const { existsSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { repoRoot } = await import('./lib.mjs');
  const root = repoRoot(input.cwd || process.cwd());
  if (!root || !existsSync(join(root, '.kaizen', 'config.json'))) process.exit(0);
  const state = await import('./review-state.mjs');
  const session = input.session_id || null;

  if (mode === 'heartbeat') state.recordHeartbeat(root, { session, source: input.source || null });
  else if (mode === 'evidence') {
    const source = state.reviewSourceOf(input.tool_name, input.tool_input);
    // The persona's model: the Agent tool's `model` parameter when Claude gave one; its definition's model is
    // not proof of what ran (`kaizen evidence` says null rather than guess).
    const model = typeof input.tool_input?.model === 'string' ? input.tool_input.model : null;
    if (source === 'code-reviewer') {
      const text = textOf(input.tool_response);
      state.recordReview(root, { verdict: state.verdictOf(text), findings: state.findingsOf(text), source, session, model });
    }
    else if (source) state.markPendingReview(root, { session, source });
    // The doubt and security practices a critical change calls for (1.6.0).
    const practice = state.practiceOf(input.tool_name, input.tool_input);
    if (practice) state.recordPractice(root, practice, { session });
  } else if (mode === 'stop') {
    const p = state.takePendingReview(root, session);
    if (p && input.transcript_path) {
      const last = lastAssistant(input.transcript_path);
      state.recordReview(root, { verdict: state.verdictOf(last.text), findings: state.findingsOf(last.text), source: p.source, session, model: last.model });
    }
  }
} catch (err) {
  process.stderr.write(`[kaizen] review-hooks: ${err.message}\n`);
}
process.exit(0);
