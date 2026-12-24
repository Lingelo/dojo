// When a review is over (1.7.1): the Stop hook records it from the message that ends it, not from the turn that
// waits for its background checks; a persona launched in the background is read from its notification.
// The transcript entries have the shapes of real ones (Claude Code 2.1.337 to 2.1.357).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { readState, writeState } from '../scripts/lib.mjs';
import { REVIEW_GATE, REVIEW_HOOKS, cleanup, cli, gitc, personaReview, statePath, tempRepo, writeFiles } from './helpers.mjs';

const BRANCH = 'feat/x';
const INTERIM = 'Code read, but no verdict yet: the independent check of the sources is still running.';
const CHANGES = '**Verdict : corrections demandées avant fusion.**\n\n## À corriger avant fusion\n\n**1. Le total est faux** (fichier:2)\n';
const APPROVE = '**Verdict:** APPROVE\n\n### Critical Issues\n- None\n';

const DIRS = [];
function repo(config = {}) {
  const dir = tempRepo({ '.kaizen/config.json': config, 'app.js': 'a\n', '.gitignore': '.transcript.jsonl\n' });
  gitc(dir, ['checkout', '-qb', BRANCH]);
  writeFiles(dir, { 'app.js': 'a\nb\nc\n' });
  gitc(dir, ['commit', '-qam', 'feat: b and c']);
  DIRS.push(dir);
  return dir;
}
test.afterEach(() => {
  while (DIRS.length) cleanup(DIRS.pop());
});

// A session: its transcript, written entry by entry, and the hooks Claude Code would call.
function session(dir, id = 'S1') {
  const file = join(dir, '.transcript.jsonl');
  const entries = [];
  const push = (e) => {
    entries.push({ timestamp: new Date().toISOString(), sessionId: id, ...e });
    writeFileSync(file, `${entries.map((x) => JSON.stringify(x)).join('\n')}\n`);
  };
  const run = (script, args, payload) => spawnSync(process.execPath, [script, ...args], { input: JSON.stringify({ cwd: dir, session_id: id, transcript_path: file, ...payload }), encoding: 'utf8' });
  const silent = (r) => {
    assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', ''], 'the review hooks are silent and exit 0');
    return r;
  };
  const result = (toolUse, toolUseResult) => push({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUse, content: 'x' }] }, toolUseResult });
  const notification = (task, toolUse, { status = 'completed', result: text = null } = {}) =>
    `<task-notification>\n<task-id>${task}</task-id>\n<tool-use-id>${toolUse}</tool-use-id>\n<output-file>/x/${task}.output</output-file>\n<status>${status}</status>\n<summary>Agent finished</summary>${
      text === null ? '' : `\n<result>${text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</result>`
    }\n</task-notification>`;
  return {
    push,
    skill: (extra = {}) => silent(run(REVIEW_HOOKS, ['--evidence'], { tool_name: 'Skill', tool_input: { skill: 'kaizen:code-review-and-quality' }, ...extra })),
    // A background agent, whose PostToolUse Kaizen sees too.
    launch(task, { type = 'general-purpose', model } = {}) {
      const r = { isAsync: true, status: 'async_launched', agentId: task, description: 'check', prompt: 'Verdict: APPROVE or REQUEST CHANGES', outputFile: `/x/${task}.output` };
      result(`toolu_${task}`, r);
      silent(run(REVIEW_HOOKS, ['--evidence'], { tool_name: 'Agent', tool_use_id: `toolu_${task}`, tool_input: { subagent_type: type, run_in_background: true, ...(model ? { model } : {}) }, tool_response: r }));
    },
    shell: (task) => result(`toolu_${task}`, { stdout: '', stderr: '', backgroundTaskId: task }),
    resume: (task, call) => result(call, { success: true, message: `Resuming agent ${task}`, resumedAgentId: task }),
    // Queued, then delivered as a turn of its own (as a user entry) or in the middle of one (as an attachment).
    enqueue: (task, o = {}) => push({ type: 'queue-operation', operation: 'enqueue', content: notification(task, o.toolUse || `toolu_${task}`, o) }),
    deliver: (task, o = {}) => push({ type: 'user', origin: { kind: 'task-notification' }, promptSource: 'system', message: { role: 'user', content: notification(task, o.toolUse || `toolu_${task}`, o) } }),
    deliverMidTurn: (task, o = {}) => push({ type: 'attachment', attachment: { type: 'queued_command', prompt: notification(task, o.toolUse || `toolu_${task}`, o) } }),
    // The turn ends on `text`; `running`: the ids Claude Code lists in background_tasks (undefined: no such field).
    stop(text, running, extra = {}) {
      push({ type: 'assistant', message: { role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'text', text }] } });
      return silent(run(REVIEW_HOOKS, ['--stop'], { last_assistant_message: text, ...(running ? { background_tasks: running.map((t) => ({ id: t, type: 'subagent', status: 'running', description: 'x' })) } : {}), ...extra }));
    },
    gitPush: () => run(REVIEW_GATE, [], { tool_name: 'Bash', tool_input: { command: 'git push' } }),
  };
}
const recorded = (dir) => (existsSync(statePath(dir, 'reviews.json')) ? JSON.parse(readFileSync(statePath(dir, 'reviews.json'), 'utf8'))[BRANCH] || null : null);
const evidence = (dir) => cli(dir, ['evidence', '--json']);

for (const [how, running] of [
  ['background_tasks says so', ['a1']],
  ['no background_tasks field: the transcript says so', undefined],
]) {
  test(`a review waiting for its background agent is recorded from the turn that ends it (${how})`, () => {
    const dir = repo();
    const s = session(dir);
    s.skill();
    s.launch('a1');
    s.stop(INTERIM, running);
    assert.equal(recorded(dir), null, 'the interim message is not the review');
    assert.match(evidence(dir).json.missing.join('\n'), /no review recorded.*(waiting|background)/s);
    s.enqueue('a1');
    s.deliver('a1');
    s.stop(CHANGES, running && []);
    const r = recorded(dir);
    assert.deepEqual([r.verdict, r.findings.required, r.reviewers, r.model], ['concerns', 1, ['code-review-and-quality'], 'claude-opus-5-6']);
    assert.equal(evidence(dir).code, 3);
    s.stop(APPROVE, running && []);
    assert.equal(recorded(dir).verdict, 'concerns', 'the mark is used once');
  });
}

test('even an interim message that looks like an approval waits for the background work', () => {
  const dir = repo();
  const s = session(dir);
  s.skill();
  s.launch('a1');
  s.stop(APPROVE, ['a1']);
  assert.equal(recorded(dir), null);
});

test('several background agents: recorded when the last one is in', () => {
  const dir = repo();
  const s = session(dir);
  s.skill();
  s.launch('a1');
  s.launch('a2');
  s.shell('b1');
  s.stop(INTERIM, ['a1', 'a2', 'b1']);
  s.deliverMidTurn('b1');
  s.deliver('a2');
  s.stop('One check is in, the other still runs.', ['a1']);
  assert.equal(recorded(dir), null);
  s.deliver('a1');
  s.stop(CHANGES, []);
  assert.equal(recorded(dir).verdict, 'concerns');
});

test('a notification queued but not delivered: a turn is about to start from it', () => {
  const dir = repo();
  const s = session(dir);
  s.skill();
  s.launch('a1');
  s.enqueue('a1');
  s.stop(INTERIM, []);
  assert.equal(recorded(dir), null);
  s.deliver('a1');
  s.stop(CHANGES, []);
  assert.equal(recorded(dir).verdict, 'concerns');
});

test('an agent resumed by SendMessage holds the review again', () => {
  const dir = repo();
  const s = session(dir);
  s.skill();
  s.launch('a1');
  s.deliver('a1');
  s.resume('a1', 'toolu_again');
  s.stop(INTERIM);
  assert.equal(recorded(dir), null);
  s.deliver('a1', { toolUse: 'toolu_again' });
  s.stop(APPROVE);
  assert.equal(recorded(dir).verdict, 'ready');
});

test('an agent that never returns: nothing recorded; stopped, or the review run again, it is', () => {
  const dir = repo();
  const s = session(dir);
  s.skill();
  s.launch('a1');
  for (let i = 0; i < 3; i++) s.stop(INTERIM, ['a1']);
  assert.equal(recorded(dir), null);
  const push = s.gitPush();
  assert.equal(push.status, 2);
  assert.match(push.stderr, /no review recorded for this branch — a review started at .* is not over/, 'the gate says why');
  // Stopped with no notification: Claude Code no longer lists it.
  s.stop(APPROVE, []);
  assert.equal(recorded(dir).verdict, 'ready');

  const again = repo();
  const t = session(again);
  t.skill();
  t.launch('a1');
  t.stop(INTERIM, ['a1']);
  spawnSync(process.execPath, ['-e', 'setTimeout(() => {}, 20)']);
  t.skill();
  t.stop(CHANGES, ['a1']);
  assert.equal(recorded(again).verdict, 'concerns', 'work launched before this review does not hold it');
});

test('a server started before the review does not hold it', () => {
  const dir = repo();
  const s = session(dir);
  s.push({ type: 'user', timestamp: '2026-01-01T00:00:00.000Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't0' }] }, toolUseResult: { backgroundTaskId: 'dev' } });
  s.skill();
  s.stop(APPROVE, ['dev']);
  assert.equal(recorded(dir).verdict, 'ready');
});

test('an agent only background_tasks knows holds the review: the transcript may be written late', () => {
  const dir = repo();
  const s = session(dir);
  s.skill();
  s.stop(APPROVE, ['late']);
  assert.equal(recorded(dir), null);
  s.launch('late');
  s.deliver('late');
  s.stop(CHANGES, []);
  assert.equal(recorded(dir).verdict, 'concerns');
});

test('the session closed in between: another session neither records nor inherits the review', () => {
  const dir = repo();
  const s = session(dir);
  s.skill();
  s.launch('a1');
  s.stop(INTERIM, ['a1']);
  const other = session(dir, 'S2');
  other.stop(APPROVE, []);
  assert.equal(recorded(dir), null);
  assert.equal(evidence(dir).code, 3);
});

test('what is edited while the review waits is unreviewed', () => {
  const dir = repo();
  const s = session(dir);
  s.skill();
  s.launch('a1');
  s.stop(INTERIM, ['a1']);
  writeFiles(dir, { 'app.js': 'a\nb\nc\nd\n' });
  gitc(dir, ['commit', '-qam', 'feat: d, while the check runs']);
  s.deliver('a1');
  s.stop(APPROVE, []);
  assert.equal(recorded(dir).verdict, 'ready');
  const e = evidence(dir);
  assert.deepEqual([e.code, e.json.review.head_reviewed], [3, false]);
  assert.match(e.json.missing.join('\n'), /1 line\(s\) changed since the review/);

  // On another branch by then: the review is not that branch's.
  const moved = repo();
  const t = session(moved);
  t.skill();
  t.launch('a1');
  t.stop(INTERIM, ['a1']);
  gitc(moved, ['checkout', '-qb', 'feat/other']);
  t.deliver('a1');
  t.stop(APPROVE, []);
  assert.equal(readState(moved, 'reviews.json', {})['feat/other'], undefined);
});

test('an unreadable review is recorded unread, replaces an older ready, and yields to the verdict written next', () => {
  const dir = repo();
  personaReview(dir);
  assert.equal(evidence(dir).code, 0);
  const s = session(dir);
  s.skill();
  s.stop('Everything is fixed and pushed.', []);
  const r = recorded(dir);
  assert.deepEqual([r.verdict, r.findings], ['unread', null]);
  const e = evidence(dir);
  assert.equal(e.code, 3);
  assert.equal(e.json.review.findings, null);
  assert.match(e.json.missing.join('\n'), /no verdict Kaizen can read.*\/kaizen:review again.*Verdict: APPROVE/s);
  const push = s.gitPush();
  assert.equal(push.status, 2);
  assert.match(push.stderr, /no verdict Kaizen can read.*Verdict: APPROVE/s);
  const friction = readFileSync(statePath(dir, 'friction.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(friction.filter((x) => /^review_/.test(x.kind)).map((x) => x.kind), ['review_recorded', 'review_unread'], 'not counted as a review');
  // Later answers of the session: no noise for those without a verdict, the first stated one is the review.
  s.stop('### Required\n- a list from another task', []);
  assert.equal(recorded(dir).verdict, 'unread', 'a section alone does not end it');
  s.stop(CHANGES, []);
  assert.equal(recorded(dir).verdict, 'concerns');
});

test('unread within the exploration ceiling: no worse than no review', () => {
  const dir = repo({ risk: { default: 'exploration' } });
  const s = session(dir);
  s.skill();
  s.stop('Done.', []);
  assert.equal(recorded(dir).verdict, 'unread');
  assert.equal(s.gitPush().status, 0);
});

test('the persona in the background: nothing at launch, its review at its notification, on the tree it was launched on', () => {
  const dir = repo();
  const s = session(dir);
  s.launch('p1', { type: 'kaizen:code-reviewer', model: 'opus' });
  assert.equal(recorded(dir), null, 'a launch notice is not a review');
  s.stop('The reviewer runs in the background.', ['p1']);
  assert.equal(recorded(dir), null);
  writeFiles(dir, { 'app.js': 'a\nb\nc\nd\n' });
  gitc(dir, ['commit', '-qam', 'feat: d, while the reviewer runs']);
  s.deliver('p1', { result: `${CHANGES}\n\`a < b && c\` never holds.` });
  s.stop('## GO\nEverything is in order.', []);
  const r = recorded(dir);
  assert.deepEqual([r.verdict, r.findings.required, r.reviewers, r.model], ['concerns', 1, ['code-reviewer'], 'opus'], 'the persona’s text, not the turn’s');
  assert.match(evidence(dir).json.missing.join('\n'), /1 line\(s\) changed since the review/);
});

test('the persona’s review delivered in the turn that pushes: read before the push is decided', () => {
  const dir = repo();
  const s = session(dir);
  s.launch('p1', { type: 'code-reviewer' });
  assert.equal(s.gitPush().status, 2, 'still running');
  s.deliverMidTurn('p1', { result: APPROVE });
  assert.equal(s.gitPush().status, 0);
  assert.equal(recorded(dir).verdict, 'ready');
});

test('two personas in the background: the worst of what came in decides; one that failed records nothing', () => {
  const dir = repo();
  const s = session(dir);
  s.launch('p1', { type: 'kaizen:code-reviewer' });
  s.launch('p2', { type: 'kaizen:code-reviewer' });
  s.deliver('p1', { result: CHANGES });
  s.deliver('p2', { result: APPROVE });
  s.stop('Both are in.', []);
  assert.equal(recorded(dir).verdict, 'concerns');

  // One after the other: the second does not lift what the first found on the same code.
  const apart = repo();
  const u = session(apart);
  u.launch('p1', { type: 'kaizen:code-reviewer' });
  u.launch('p2', { type: 'kaizen:code-reviewer' });
  u.deliver('p1', { result: CHANGES });
  u.stop('One is in.', ['p2']);
  u.deliver('p2', { result: APPROVE });
  u.stop('Both are in.', []);
  assert.equal(recorded(apart).verdict, 'concerns');
  // Launched again on that code, it is a new review.
  spawnSync(process.execPath, ['-e', 'setTimeout(() => {}, 20)']);
  u.launch('p3', { type: 'kaizen:code-reviewer' });
  u.deliver('p3', { result: APPROVE });
  u.stop('Reviewed again.', []);
  assert.equal(recorded(apart).verdict, 'ready');
  // A review of newer code, recorded while an older one still ran, stands.
  u.launch('p4', { type: 'kaizen:code-reviewer' });
  writeFiles(apart, { 'app.js': 'a\nb\nc\nd\n' });
  personaReview(apart);
  const { tree } = recorded(apart);
  u.deliver('p4', { result: CHANGES });
  u.stop('The older review is in.', []);
  assert.deepEqual([recorded(apart).tree, recorded(apart).verdict], [tree, 'ready']);

  const failed = repo();
  const t = session(failed);
  t.launch('p1', { type: 'kaizen:code-reviewer' });
  t.deliver('p1', { status: 'failed' });
  t.stop('The reviewer failed.', []);
  assert.equal(recorded(failed), null);
});

test('a persona already awaited when the review skill starts is not forgotten, nor lifted by a milder review', () => {
  const dir = repo();
  const s = session(dir);
  s.launch('p1', { type: 'kaizen:code-reviewer' });
  s.skill();
  s.stop(APPROVE, ['p1']);
  assert.equal(recorded(dir).verdict, 'ready');
  const e = evidence(dir);
  assert.equal(e.code, 3, 'the persona still runs');
  assert.match(e.json.missing.join('\n'), /a review started at .* is not over/);
  s.deliver('p1', { result: CHANGES });
  s.stop('The reviewer is back.', []);
  assert.deepEqual([recorded(dir).verdict, recorded(dir).reviewers], ['concerns', ['code-reviewer']]);

  // Back while the skill runs: its worse verdict stands on the same code.
  const during = repo();
  const t = session(during);
  t.launch('p1', { type: 'kaizen:code-reviewer' });
  t.skill();
  t.deliverMidTurn('p1', { result: CHANGES });
  t.stop(APPROVE, []);
  assert.equal(recorded(during).verdict, 'concerns');
});

test('two personas: evidence waits for the second; one that is gone without a word holds nothing', () => {
  const dir = repo();
  const s = session(dir);
  s.launch('p1', { type: 'kaizen:code-reviewer' });
  s.launch('p2', { type: 'kaizen:code-reviewer' });
  s.deliver('p1', { result: APPROVE });
  s.stop('One is in.', ['p2']);
  assert.equal(recorded(dir).verdict, 'ready');
  assert.equal(evidence(dir).code, 3);
  s.stop('The other one was stopped.', []);
  assert.equal(evidence(dir).code, 0);
  s.deliver('p2', { result: CHANGES });
  s.stop('It was late.', []);
  assert.equal(recorded(dir).verdict, 'concerns', 'a late notification is still read');
});

test('a persona launched on another branch than the one the skill still reviews is awaited for its own', () => {
  const dir = repo();
  gitc(dir, ['branch', 'feat/y']);
  const s = session(dir);
  s.skill();
  s.launch('a1');
  s.stop(INTERIM, ['a1']);
  gitc(dir, ['checkout', '-q', 'feat/y']);
  personaReview(dir);
  assert.equal(evidence(dir).code, 0);
  s.launch('p1', { type: 'kaizen:code-reviewer' });
  assert.equal(evidence(dir).code, 3, 'awaited');
  s.deliver('p1', { result: CHANGES });
  s.stop('The reviewer is back.', ['a1']);
  assert.equal(readState(dir, 'reviews.json', {})['feat/y'].verdict, 'concerns');
  // The skill's review of the first branch goes on.
  gitc(dir, ['checkout', '-q', BRANCH]);
  s.deliver('a1');
  s.stop(CHANGES, []);
  assert.deepEqual([recorded(dir).verdict, recorded(dir).reviewers], ['concerns', ['code-review-and-quality']]);
});

test('each awaited review expires on its own', () => {
  const dir = repo();
  const old = new Date(Date.now() - 7 * 3600 * 1000).toISOString();
  const s = session(dir);
  s.launch('p1', { type: 'kaizen:code-reviewer' });
  const mark = readState(dir, 'review-pending.json', null);
  writeState(dir, 'review-pending.json', { ...mark, agents: mark.agents.map((a) => ({ ...a, snapshot: { ...a.snapshot, at: old } })) });
  s.skill();
  s.stop(APPROVE);
  assert.equal(evidence(dir).code, 0, 'the lost persona no longer holds the new review');
});

test('a persona that comes back empty is unread, as in the foreground', () => {
  const dir = repo();
  personaReview(dir);
  const s = session(dir);
  s.launch('p1', { type: 'kaizen:code-reviewer' });
  s.deliver('p1', { result: '' });
  s.stop('Nothing came.', []);
  assert.equal(recorded(dir).verdict, 'unread');
});

test('an unread review does not lift a newer one', () => {
  const dir = repo();
  const s = session(dir);
  s.skill();
  s.stop('Done.', []);
  personaReview(dir, '### Critical Issues\n- the refund is applied twice\n');
  s.stop(APPROVE, []);
  assert.equal(recorded(dir).verdict, 'blocked', 'on the same code, the worse one stands');

  const moved = repo();
  const t = session(moved);
  t.skill();
  t.stop('Done.', []);
  writeFiles(moved, { 'app.js': 'a\nb\nc\nd\n' });
  personaReview(moved, CHANGES);
  const { tree } = recorded(moved);
  t.stop(APPROVE, []);
  assert.deepEqual([recorded(moved).tree, recorded(moved).verdict], [tree, 'concerns'], 'the newer code’s review stands');
});

test('the branch changed while the skill reviewed: neither branch is approved', () => {
  const dir = repo();
  gitc(dir, ['branch', 'feat/y']);
  personaReview(dir);
  const s = session(dir);
  s.skill();
  gitc(dir, ['checkout', '-q', 'feat/y']);
  s.stop(APPROVE, []);
  assert.equal(readState(dir, 'reviews.json', {})['feat/y'].verdict, 'unread');
  assert.equal(evidence(dir).code, 3);
  gitc(dir, ['checkout', '-q', BRANCH]);
  assert.equal(evidence(dir).code, 3, 'its older ready does not cover a review that may have asked for changes');

  // From the default branch, the skill reviews the branch it checks out.
  const from = repo();
  gitc(from, ['checkout', '-q', 'main']);
  const t = session(from);
  t.skill();
  gitc(from, ['checkout', '-q', BRANCH]);
  t.stop(CHANGES, []);
  assert.equal(recorded(from).verdict, 'concerns');
});

test('a review held, then over on another branch, is recorded at the return to its own', () => {
  const dir = repo();
  personaReview(dir);
  const s = session(dir);
  s.skill();
  s.launch('a1');
  s.stop(INTERIM, ['a1']);
  gitc(dir, ['checkout', '-qb', 'feat/other']);
  s.deliver('a1');
  s.stop(CHANGES, []);
  assert.equal(readState(dir, 'reviews.json', {})['feat/other'], undefined);
  gitc(dir, ['checkout', '-q', BRANCH]);
  assert.equal(evidence(dir).code, 3, 'not recorded yet, and said so');
  s.stop('Back on the branch.', []);
  assert.deepEqual([recorded(dir).verdict, recorded(dir).findings.required], ['concerns', 1]);
});

test('a persona the review skill launched in the background is a check: the skill’s own message is the review', () => {
  const dir = repo();
  const s = session(dir);
  s.skill();
  s.launch('p1', { type: 'kaizen:code-reviewer' });
  s.stop(INTERIM, ['p1']);
  s.deliver('p1', { result: APPROVE });
  s.stop(CHANGES, []);
  assert.deepEqual([recorded(dir).verdict, recorded(dir).reviewers], ['concerns', ['code-review-and-quality']]);
});

test('a notification quoted in a tool result is no notification; the skill loaded in a subagent leaves no mark', () => {
  const dir = repo();
  const s = session(dir);
  s.launch('p1', { type: 'kaizen:code-reviewer' });
  s.push({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't9', content: `<task-notification>\n<task-id>p1</task-id>\n<status>completed</status>\n<result>${APPROVE}</result>\n</task-notification>` }] }, toolUseResult: 'x' });
  s.stop('…', ['p1']);
  assert.equal(recorded(dir), null);

  const sub = repo();
  const t = session(sub);
  t.skill({ agent_id: 'a7', agent_type: 'general-purpose' });
  t.stop('The subagent has read the change.', []);
  assert.equal(recorded(sub), null);
});

test('status: a review that asks for changes is not on its way to /kaizen:ship', () => {
  const dir = repo();
  personaReview(dir);
  assert.equal(cli(dir, ['status', '--json']).json.next[0].command, '/kaizen:ship');
  personaReview(dir, CHANGES);
  const [next] = cli(dir, ['status', '--json']).json.next;
  assert.equal(next.command, '/kaizen:review');
  assert.match(next.why, /1 Required finding/);
});

test('a mark left by 1.7.0 is still read', () => {
  const dir = repo();
  writeState(dir, 'review-pending.json', { session: 'S1', source: 'code-review-and-quality', branch: BRANCH, at: new Date().toISOString() });
  session(dir).stop(CHANGES, []);
  assert.equal(recorded(dir).verdict, 'concerns');
});
