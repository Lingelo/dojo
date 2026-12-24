#!/usr/bin/env node
// Kaizen — hooks that record what the agent cannot declare itself.
//
//   --evidence  (PostToolUse, Agent/Task/Skill): agent-skills' review. Its code-reviewer persona (`/ship`)
//               returns its review: recorded at once, verdict read from its text — launched in the background, it
//               returns a launch notice: marked for --stop. Its review skill (`/kaizen:review`) only loads
//               instructions: marked for --stop.
//   --stop      (Stop): the marked review is recorded from the message that ends it, with the tree it read. While
//               background work it started still runs, nothing is recorded (review-turns.mjs).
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
      const { launchOf, textOf } = await import('./review-turns.mjs');
      const launch = launchOf(input.tool_response);
      const text = textOf(input.tool_response);
      // In a subagent, the notification goes to that subagent: its review is never seen here.
      if (launch) {
        if (launch.task && !input.agent_id) state.markPendingAgent(root, { session, source, model, task: launch.task, call: input.tool_use_id || null });
      } else state.recordReview(root, { verdict: state.verdictOf(text), findings: state.findingsOf(text), source, session, model });
    }
    // Loaded by a subagent, the skill's review ends in that subagent, not at this session's Stop.
    else if (source && !input.agent_id) state.markPendingReview(root, { session, source });
    // The doubt and security practices a critical change calls for (1.6.0).
    const practice = state.practiceOf(input.tool_name, input.tool_input);
    if (practice) state.recordPractice(root, practice, { session });
  } else if (mode === 'stop') {
    const { settleReview } = await import('./review-turns.mjs');
    settleReview(root, { session, transcript: input.transcript_path || null, tasks: input.background_tasks ?? null, message: input.last_assistant_message ?? null, turnOver: true });
  }
} catch (err) {
  process.stderr.write(`[kaizen] review-hooks: ${err.message}\n`);
}
process.exit(0);
