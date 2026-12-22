// Measures that help alone (1.7.0): what each change that reached the default branch cost (ledger ↔ merged
// changes), and where a change waits (first review, review → merge, CI queue) — from GitHub, `null` with the
// reason without it.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { appendState } from '../scripts/lib.mjs';
import { FAKE_GH, cleanup, cli, gitc, tempRepo, writeFiles } from './helpers.mjs';

const H = 3600000;
const iso = (ms) => new Date(ms).toISOString();

// main ← a merge of feat/SHOP-12-totals, a merge of fix/rounding, a direct chore, a squash of feat/search.
function history() {
  const dir = tempRepo({ '.kaizen/config.json': {}, 'app.js': '0\n' });
  const branch = (name, file, msg) => {
    gitc(dir, ['checkout', '-qb', name]);
    writeFiles(dir, { [file]: `${name}\n` });
    gitc(dir, ['add', '-A'], ['commit', '-qm', msg], ['checkout', '-q', 'main'], ['merge', '-q', '--no-ff', '--no-edit', name]);
  };
  branch('feat/SHOP-12-totals', 'totals.js', 'feat: totals');
  branch('fix/rounding', 'round.js', 'fix: rounding');
  writeFiles(dir, { 'notes.txt': 'x\n' });
  gitc(dir, ['add', '-A'], ['commit', '-qm', 'chore: notes']);
  writeFiles(dir, { 'search.js': 'search\n' });
  gitc(dir, ['add', '-A'], ['commit', '-qm', 'feat: search (#7)']);
  const at = iso(Date.now() - 2 * H);
  const turn = (item, model, tokens) => appendState(dir, 'ledger.jsonl', JSON.stringify({ at, item, kind: 'feature', usage: { input_tokens: tokens, output_tokens: 0, by_model: { [model]: { input_tokens: tokens, output_tokens: 0 } } } }));
  turn('SHOP-12', 'opus', 1e6); // $4
  turn('branch:fix/rounding', 'sonnet', 1e6); // $2
  turn('branch:feat/search', 'haiku', 1e7); // $1
  return dir;
}
const gitOut = (dir, args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();

test('cost_per_change: merged changes matched to their ledger item by Jira key and merge branch; squash merges need GitHub', () => {
  const dir = history();
  try {
    const m = cli(dir, ['metrics', '--since', '30d', '--no-github']).json;
    const c = m.cost_per_change;
    assert.equal(c.changes, 5, 'first-parent changes on main, the initial commit included');
    assert.equal(c.matched, 2, 'the two merges; the init and the chore have no item, the squash needs GitHub');
    assert.equal(c.unmatched_share, 0.6);
    assert.equal(c.usd_median, 3);
    assert.equal(c.usd_p90, 4);
    assert.deepEqual(c.by_kind, { feature: { changes: 1, usd_median: 4 }, fix: { changes: 1, usd_median: 2 } });
    assert.deepEqual(c.top.map((t) => [t.item, t.cost]), [['SHOP-12', 4], ['branch:fix/rounding', 2]]);
    assert.equal(c.unit, '$');
    assert.match(c.method, /Jira key in its subject, else its merge's branch/);
    assert.equal(c.reason, null);
    assert.deepEqual(m.waits, { pr_to_first_review_hours_median: null, review_to_merge_hours_median: null, prs: 0, reviewed_prs: 0, ci_queue_minutes_median: null, ci_jobs: 0, method: m.waits.method, reason: '--no-github' });
  } finally {
    cleanup(dir);
  }
});

test('with GitHub: the squash merge matched through its PR; waits from the reviews and the Actions jobs', () => {
  const dir = history();
  try {
    const created = Date.now() - 10 * H;
    const state = join(dir, 'gh.json');
    writeFileSync(
      state,
      JSON.stringify({
        log: [],
        prs: [
          { number: 7, title: 'search', createdAt: iso(created), mergedAt: iso(created + 5 * H), additions: 1, deletions: 0, headRefName: 'feat/search', mergeCommit: { oid: gitOut(dir, ['rev-parse', 'HEAD']) }, author: { login: 'ana' }, reviews: [{ author: { login: 'ana' }, submittedAt: iso(created + H) }, { author: { login: 'bob' }, submittedAt: iso(created + 2 * H) }, { author: { login: 'bob' }, submittedAt: iso(created + 4 * H) }] },
          { number: 6, title: 'rounding', createdAt: iso(created), mergedAt: iso(created + H), additions: 1, deletions: 0, headRefName: 'fix/rounding', mergeCommit: null, author: { login: 'ana' }, reviews: [{ author: { login: 'ana' }, submittedAt: iso(created) }] },
        ],
        runs: [{ id: 11 }, { id: 12 }],
        jobs: {
          11: [{ created_at: iso(created), started_at: iso(created + 4 * 60000) }, { created_at: iso(created), started_at: iso(created + 2 * 60000) }],
          12: [{ created_at: iso(created), started_at: null }],
        },
      }),
    );
    const env = { KAIZEN_GH: FAKE_GH, FAKE_GH_STATE: state };
    const m = cli(dir, ['metrics', '--since', '30d'], { env }).json;
    assert.equal(m.cost_per_change.matched, 3, 'the squash merge through the PR’s head branch');
    assert.deepEqual(m.cost_per_change.by_kind.feature, { changes: 2, usd_median: 2.5 });
    const w = m.waits;
    assert.equal(w.prs, 2);
    assert.equal(w.reviewed_prs, 1, 'the author’s own review is not a review');
    assert.equal(w.pr_to_first_review_hours_median, 2);
    assert.equal(w.review_to_merge_hours_median, 1, 'last review before the merge → merge');
    assert.deepEqual([w.ci_queue_minutes_median, w.ci_jobs], [3, 2], 'a job never started is no data');
    assert.equal(w.reason, null);
    const asked = JSON.parse(readFileSync(state, 'utf8')).log.find((l) => l.op === 'pr list').json.split(',');
    for (const f of ['headRefName', 'mergeCommit', 'author', 'reviews']) assert.ok(asked.includes(f), f);

    // Actions unavailable: the PR waits stay, the CI one says why.
    const st = JSON.parse(readFileSync(state, 'utf8'));
    delete st.runs;
    writeFileSync(state, JSON.stringify(st));
    const w2 = cli(dir, ['metrics', '--since', '30d'], { env }).json.waits;
    assert.deepEqual([w2.pr_to_first_review_hours_median, w2.ci_queue_minutes_median, w2.reason], [2, null, 'ci: GitHub Actions API unavailable']);

    // A gh that refuses the 1.7.0 fields: the 1.6.0 query once more — lead time and batch size keep GitHub
    // as their source; the squash merge and the review waits go without, and say why (review of 1.7.0).
    const before = cli(dir, ['metrics', '--since', '30d'], { env }).json;
    writeFileSync(state, JSON.stringify({ ...JSON.parse(readFileSync(state, 'utf8')), rejectFields: ['reviews'] }));
    const m3 = cli(dir, ['metrics', '--since', '30d'], { env }).json;
    assert.equal(m3.throughput.lead_time_method, 'PR opened → merged (GitHub)');
    assert.equal(m3.throughput.lead_time_hours_median, before.throughput.lead_time_hours_median);
    assert.equal(m3.batch_size.source, before.batch_size.source);
    assert.equal(m3.cost_per_change.matched, 2, 'no head branch: the squash merge unmatched');
    assert.equal(m3.waits.pr_to_first_review_hours_median, null);
    assert.match(m3.waits.reason, /GitHub returned no reviews field/);
  } finally {
    cleanup(dir);
  }
});

test('null with the reason: no ledger, gh unavailable', () => {
  const dir = tempRepo({ '.kaizen/config.json': {}, 'app.js': '0\n' });
  try {
    gitc(dir, ['commit', '-q', '--allow-empty', '-m', 'feat: x']);
    const m = cli(dir, ['metrics', '--since', '30d'], { env: { KAIZEN_GH: join(dir, 'no-such-gh.mjs') } }).json;
    assert.deepEqual([m.cost_per_change.usd_median, m.cost_per_change.reason], [null, 'no turn recorded in the ledger (the Stop hook fills it in a Kaizen repo)']);
    assert.match(m.waits.reason, /^GitHub unavailable/);
    assert.equal(m.waits.pr_to_first_review_hours_median, null);
  } finally {
    cleanup(dir);
  }
});
