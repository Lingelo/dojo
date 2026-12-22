// Kaizen — delivery metrics (DORA, approximated from git and GitHub) and loop health.
//
// DORA 2025: throughput (deployment frequency, change lead time, rework rate) and instability
// (change failure rate, time to restore). Kaizen does not deploy:
// these values are **approximations** from the default branch and GitHub; each metric states its method.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { TIERS, isSpecFile, readRisk, specFiles, tierRank } from './agentskills.mjs';
import { costByKind, itemCosts, jiraKey, kindOf, pricingOf, readLedger } from './ledger.mjs';
import { FRICTION, stateFile, defaultBranch, docsRoot, ghCommand, git, loadConfig, parseFrontmatter, usageTotal, walkMarkdown } from './lib.mjs';

const DAY = 86400 * 1000;
export const FIX_RE = /^(fix|hotfix|revert)(\(|!|:)|^Revert "/i;

function median(xs) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const round = (x, d = 1) => (x === null || x === undefined ? null : Math.round(x * 10 ** d) / 10 ** d);

export function parseSince(since) {
  const m = /^(\d+)([dwm])$/.exec(since || '90d');
  if (!m) throw new Error(`--since expected as 30d, 12w or 6m: "${since}"`);
  const n = Number(m[1]) * (m[2] === 'd' ? 1 : m[2] === 'w' ? 7 : 30);
  return { days: n, from: new Date(Date.now() - n * DAY) };
}

function changesOnDefault(root, branch, from) {
  const ref = git(root, ['rev-parse', '--verify', '--quiet', `origin/${branch}`], { allowFail: true }) ? `origin/${branch}` : branch;
  const out = git(root, ['log', '--first-parent', ref, `--since=${from.toISOString()}`, '--format=%H%x09%P%x09%cI%x09%s', '-n', '1000'], { allowFail: true });
  if (!out) return [];
  return out.split('\n').map((line) => {
    const [sha, parents, date, subject] = line.split('\t');
    const ps = parents.split(' ').filter(Boolean);
    const range = ps.length > 1 ? [`${ps[0]}`, sha] : ps.length ? [`${sha}^`, sha] : null;
    let files = [];
    let lines = 0;
    if (range) {
      const ns = git(root, ['diff', '--numstat', range[0], range[1]], { allowFail: true }) || '';
      for (const l of ns.split('\n').filter(Boolean)) {
        const [a, d, f] = l.split('\t');
        files.push(f);
        if (a !== '-') lines += Number(a) + Number(d);
      }
    }
    // Lead time: from the oldest commit of the merged branch to the merge (merges only).
    let leadHours = null;
    if (ps.length > 1) {
      const first = git(root, ['log', '--format=%aI', `${ps[0]}..${ps[1]}`], { allowFail: true });
      const dates = (first || '').split('\n').filter(Boolean).map(Date.parse);
      if (dates.length) leadHours = (Date.parse(date) - Math.min(...dates)) / 3600000;
    }
    return { sha, merge: ps.length > 1, date, subject, files, lines, leadHours, fix: FIX_RE.test(subject) };
  });
}

// `gh` with these arguments, its JSON answer; null when gh is missing, not authenticated, or fails.
function ghJson(args, cwd) {
  try {
    const [cmd, argv] = ghCommand(args);
    return JSON.parse(execFileSync(cmd, argv, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30000, maxBuffer: 64 * 1024 * 1024 }));
  } catch {
    return null;
  }
}

// 1.7.0: the head branch and the merge commit (cost per change, squash merges), the author and the reviews
// (waiting times). Fields of `gh pr list --json`; a field gh does not return is read as no data.
// The heavier query fails (an older gh, a GraphQL cost limit, the timeout): the 1.6.0 fields once more, so
// lead time and batch size keep their GitHub source; only the 1.7.0 figures go without.
function prsFromGitHub(from, cwd) {
  const list = (fields) => ghJson(['pr', 'list', '--state', 'merged', '--limit', '300', '--search', `merged:>=${from.toISOString().slice(0, 10)}`, '--json', fields], cwd);
  const base = 'number,createdAt,mergedAt,additions,deletions,title';
  const prs = list(`${base},headRefName,mergeCommit,author,reviews`) ?? list(base);
  return Array.isArray(prs) ? prs : null;
}

const LEARNING_REF = /learnings\/[\w./-]+\.md/g;

function loopHealth(root, from, branch) {
  const config = loadConfig(root);
  let docs;
  try {
    docs = docsRoot(root, config);
  } catch {
    return null;
  }
  const learningsDir = join(docs, 'learnings');
  const learnings = walkMarkdown(learningsDir).map((f) => ({ f, data: parseFrontmatter(readFileSync(f, 'utf8')).data || {} }));
  // What plans the work: agent-skills' specs (delta and module specs included) and plan.
  const plans = [...specFiles(root).map((f) => join(root, f)), join(root, 'tasks', 'plan.md'), join(root, 'tasks', 'todo.md')].filter((f) => existsSync(f));
  // A plan touched in the window counts as recent: agent-skills' files carry no date.
  const touched = (f) => {
    const d = parseFrontmatter(readFileSync(f, 'utf8')).data?.date;
    if (d) return Date.parse(d) >= from.getTime();
    const last = git(root, ['log', '-1', '--format=%cI', '--', relative(root, f)], { allowFail: true });
    return last ? Date.parse(last) >= from.getTime() : true;
  };
  const recentPlans = plans.filter(touched);
  const cited = new Set();
  for (const p of recentPlans) for (const m of readFileSync(p, 'utf8').matchAll(LEARNING_REF)) cited.add(m[0]);
  // A citation in a plan says a learning was read; a citation in a commit message that reached the
  // default branch says it changed code.
  const appliedIn = new Set();
  const ref = git(root, ['rev-parse', '--verify', '--quiet', `origin/${branch}`], { allowFail: true }) ? `origin/${branch}` : branch;
  const bodies = git(root, ['log', ref, `--since=${from.toISOString()}`, '--format=%B'], { allowFail: true }) || '';
  for (const m of bodies.matchAll(LEARNING_REF)) appliedIn.add(m[0]);

  // Never cited anywhere (plans, commits) and older than the window: a candidate for pruning
  // (/kaizen:learn prune) — a learning nobody reads back closes no loop.
  const everCited = new Set(appliedIn);
  for (const f of plans) for (const m of readFileSync(f, 'utf8').matchAll(LEARNING_REF)) everCited.add(m[0]);
  const allBodies = git(root, ['log', ref, '--format=%B', '-n', '5000'], { allowFail: true }) || '';
  for (const m of allBodies.matchAll(LEARNING_REF)) everCited.add(m[0]);
  const key = (f) => `learnings/${relative(learningsDir, f).split(sep).join('/')}`;
  const neverCited = learnings
    .filter((l) => !(l.data.date && Date.parse(l.data.date) >= from.getTime()))
    .map((l) => key(l.f))
    .filter((k) => ![...everCited].some((c) => c.endsWith(k)));
  const used = new Set([...cited, ...appliedIn]);
  return {
    learnings_total: learnings.length,
    learnings_new: learnings.filter((l) => l.data.date && Date.parse(l.data.date) >= from.getTime()).length,
    plans_touched: recentPlans.length,
    learnings_cited_by_plans: cited.size,
    learnings_applied_in_commits: appliedIn.size,
    learning_reuse_rate: learnings.length && (recentPlans.length || appliedIn.size) ? round(used.size / learnings.length, 2) : null,
    learning_reuse_method: 'distinct learnings cited by a plan touched in the window (SPEC.md, tasks/) or by a commit message in the window / existing learnings — a plan citation means "read", a commit citation means "applied"',
    learnings_never_cited: neverCited.length,
    learnings_never_cited_sample: neverCited.slice(0, 10),
  };
}

export function computeMetrics(root, { since = '90d', useGitHub = true } = {}) {
  const { days, from } = parseSince(since);
  const branch = defaultBranch(root);
  if (!branch) throw new Error('default branch not found');
  const changes = changesOnDefault(root, branch, from);
  const weeks = Math.max(1, days / 7);

  // Change failure (approximated): a change followed within 7 days by a fix/revert touching its files.
  const chrono = [...changes].reverse();
  let failed = 0;
  chrono.forEach((c, i) => {
    if (c.fix) return;
    const t = Date.parse(c.date);
    const files = new Set(c.files);
    const followed = chrono.slice(i + 1).some((d) => d.fix && Date.parse(d.date) - t <= 7 * DAY && d.files.some((f) => files.has(f)));
    c.failed = followed;
    if (followed) failed++;
  });
  const nonFix = changes.filter((c) => !c.fix).length;

  const prs = useGitHub ? prsFromGitHub(from, root) : null;
  const leadFromPrs = prs?.map((p) => (Date.parse(p.mergedAt) - Date.parse(p.createdAt)) / 3600000).filter((h) => h >= 0) || [];
  const leadFromMerges = changes.map((c) => c.leadHours).filter((h) => h !== null);
  const sizes = prs?.length ? prs.map((p) => p.additions + p.deletions) : changes.map((c) => c.lines);
  const config = loadConfig(root);

  return {
    window: { since, days, from: from.toISOString().slice(0, 10), default_branch: branch },
    changes: changes.length,
    throughput: {
      deployment_frequency_per_week: round(changes.length / weeks),
      deployment_frequency_method: 'changes that reached the default branch (deployment proxy)',
      lead_time_hours_median: round(median(leadFromPrs.length ? leadFromPrs : leadFromMerges)),
      lead_time_method: leadFromPrs.length ? 'PR opened → merged (GitHub)' : leadFromMerges.length ? 'first commit → merge (git)' : 'unavailable (squash merges without GitHub access)',
      rework_rate: changes.length ? round(changes.filter((c) => c.fix).length / changes.length, 2) : null,
      rework_method: 'share of fix / hotfix / revert changes',
    },
    instability: {
      change_failure_rate: nonFix ? round(failed / nonFix, 2) : null,
      change_failure_method: 'changes followed within 7 days by a fix or revert touching the same files',
      time_to_restore_hours_median: null,
      time_to_restore_method: 'unavailable: Kaizen records no deployment nor incident',
    },
    by_risk: byRisk(root, changes, weeks, from),
    cost_per_change: costPerChange(root, changes, prs, config),
    waits: waits(root, prs, from, useGitHub),
    batch_size: {
      lines_median: round(median(sizes), 0),
      lines_p90: sizes.length ? [...sizes].sort((a, b) => a - b)[Math.floor(sizes.length * 0.9)] ?? null : null,
      over_limit_share: sizes.length ? round(sizes.filter((s) => s > config.pr.max_lines).length / sizes.length, 2) : null,
      max_lines: config.pr.max_lines,
      source: prs?.length ? 'GitHub PRs' : 'diffstat git',
    },
    kaizen_loop: loopHealth(root, from, branch),
    friction: friction(root, from),
    work_items: workItems(root, from, config),
  };
}

// --- Per risk tier (1.6.0) --------------------------------------------------------------------------

// Blobs `<rev>:<path>` read in one `git cat-file --batch` (one process for every change): text, or null
// when the path is not in that commit.
function readBlobs(root, specs) {
  if (!specs.length) return [];
  let buf;
  try {
    buf = execFileSync('git', ['cat-file', '--batch'], { cwd: root, input: `${specs.join('\n')}\n`, maxBuffer: 256 * 1024 * 1024, stdio: ['pipe', 'pipe', 'ignore'] });
  } catch {
    return specs.map(() => null);
  }
  const out = [];
  let i = 0;
  for (let n = 0; n < specs.length; n++) {
    const nl = buf.indexOf(10, i);
    if (nl < 0) {
      out.push(null);
      continue;
    }
    const header = buf.subarray(i, nl).toString('utf8');
    i = nl + 1;
    const m = / blob (\d+)$/.exec(header);
    if (!m) {
      out.push(null); // missing, ambiguous, or not a blob
      continue;
    }
    const size = Number(m[1]);
    out.push(buf.subarray(i, i + size).toString('utf8'));
    i += size + 1;
  }
  return out;
}

// The tier of each change: the highest `Risk:` line of the spec files it touches (as they are in that
// commit; an invalid value counts as critical, as the gates apply it), else SPEC.md's (or docs/SPEC.md's)
// at that commit; none declared → `unknown`.
function tiersOf(root, changes) {
  const specs = [];
  const index = changes.map((c) => {
    const touched = c.files.filter((f) => isSpecFile(f) && f !== 'SPEC.md' && f !== 'docs/SPEC.md');
    const at = (p) => specs.push(`${c.sha}:${p}`) - 1;
    return { touched: touched.map(at), main: ['SPEC.md', 'docs/SPEC.md'].map(at) };
  });
  const blobs = readBlobs(root, specs);
  const tierOf = (i) => {
    const r = readRisk(blobs[i]);
    return r.declared || (r.invalid !== null ? 'critical' : null);
  };
  return index.map(({ touched, main }) => {
    const declared = touched.map(tierOf).filter(Boolean);
    if (declared.length) return declared.sort((a, b) => tierRank(b) - tierRank(a))[0];
    for (const i of main) if (tierOf(i)) return tierOf(i);
    return 'unknown';
  });
}

function byRisk(root, changes, weeks, from) {
  const tiers = tiersOf(root, changes);
  const events = readFriction(root).filter((e) => Date.parse(e.at) >= from.getTime());
  const out = {};
  for (const t of [...TIERS, 'unknown']) {
    const mine = changes.filter((_, i) => tiers[i] === t);
    const nonFix = mine.filter((c) => !c.fix);
    out[t] = {
      changes: mine.length,
      deployment_frequency_per_week: round(mine.length / weeks),
      rework_rate: mine.length ? round(mine.filter((c) => c.fix).length / mine.length, 2) : null,
      change_failure_rate: nonFix.length ? round(nonFix.filter((c) => c.failed).length / nonFix.length, 2) : null,
      friction_events: events.filter((e) => (TIERS.includes(e.risk) ? e.risk : 'unknown') === t).length,
    };
  }
  out.method =
    "a change's tier: the highest Risk: line of the spec files it touches, else SPEC.md's at that commit, else unknown; " +
    "a friction event's: the tier logged with it (1.6.0), else unknown; rates as above, within each tier (a fix counts in the tier in effect when it landed)";
  return out;
}

// --- Cost per change and waiting times (1.7.0) ---------------------------------------------------------

const p90 = (xs) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * 0.9))] : null);
const JIRA_IN_SUBJECT = /\b([A-Z][A-Z0-9]+-\d+)\b/;
const MERGE_PR = /^Merge pull request #\d+ from [^/\s]+\/(\S+)/;
const MERGE_BRANCH = /^Merge (?:remote-tracking )?branch '([^']+)'/;

// What each change that reached the default branch cost: its work item in the ledger (ledger.mjs workItem —
// the branch's Jira key, else the branch), found from the change's subject (a Jira key), its merge's branch,
// or the GitHub PR it is the merge commit of (squash merges). The item's whole cost, before the window too.
export function costPerChange(root, changes, prs, config = loadConfig(root)) {
  const pricing = pricingOf(config);
  const method =
    "each change on the default branch in the window ↔ its ledger work item: a Jira key in its subject, else its merge's branch " +
    "(Merge pull request … from owner/branch, Merge branch 'x'), else the head branch of the GitHub PR whose merge commit it is; " +
    "cost = the item's whole cost in the ledger (turns before the window included; an item merged in several changes counts for each)";
  const base = { changes: changes.length, matched: 0, unmatched_share: null, usd_median: null, usd_p90: null, by_kind: {}, top: [], unit: pricing.unit, method };
  const entries = readLedger(root);
  if (!entries.length) return { ...base, reason: 'no turn recorded in the ledger (the Stop hook fills it in a Kaizen repo)' };
  if (!changes.length) return { ...base, reason: 'no change reached the default branch in the window' };
  const items = new Map(itemCosts(entries, pricing).filter((i) => i.item !== 'unattributed').map((i) => [i.item, i]));
  const bySha = new Map((prs || []).filter((p) => p.mergeCommit?.oid).map((p) => [p.mergeCommit.oid, p]));
  const matched = [];
  for (const c of changes) {
    const branch = MERGE_PR.exec(c.subject)?.[1] || MERGE_BRANCH.exec(c.subject)?.[1] || bySha.get(c.sha)?.headRefName || null;
    const keys = [JIRA_IN_SUBJECT.exec(c.subject)?.[1], branch && jiraKey(branch), branch && `branch:${branch}`].filter(Boolean);
    const key = keys.find((k) => items.has(k));
    if (!key) continue;
    const it = items.get(key);
    const type = /^([a-z]+)(\(|!|:)/i.exec(c.subject)?.[1];
    matched.push({ sha: c.sha.slice(0, 7), subject: c.subject, item: key, kind: (branch && kindOf(/^([a-z]+)\//i.exec(branch)?.[1])) || kindOf(type) || it.kind || 'other', cost: it.cost });
  }
  if (!matched.length) return { ...base, unmatched_share: 1, reason: 'no change matched a ledger item: branches without a Jira key nor a merge commit naming them, or squash merges without GitHub access' };
  const by_kind = {};
  for (const m of matched) (by_kind[m.kind] ||= []).push(m.cost);
  return {
    ...base,
    matched: matched.length,
    unmatched_share: round(1 - matched.length / changes.length, 2),
    usd_median: round(median(matched.map((m) => m.cost)), 2),
    usd_p90: round(p90(matched.map((m) => m.cost)), 2),
    by_kind: Object.fromEntries(Object.entries(by_kind).map(([k, v]) => [k, { changes: v.length, usd_median: round(median(v), 2) }])),
    top: [...matched].sort((a, b) => b.cost - a.cost).slice(0, 5),
    reason: null,
  };
}

// Where a change waits (GitHub only): PR opened → first review by someone else than its author; last review
// before the merge → merge; and GitHub Actions jobs, created → started (the 10 latest completed runs of the
// window). Kaizen's own review runs before the push, so before the PR: it is no "first review".
export function waits(root, prs, from, useGitHub = true) {
  const method =
    'GitHub: PR opened → first review by another account (bots count); last review before the merge → merge; ' +
    'GitHub Actions jobs created → started, over the 10 latest completed runs of the window (11 API calls at most)';
  const none = { pr_to_first_review_hours_median: null, review_to_merge_hours_median: null, prs: 0, reviewed_prs: 0, ci_queue_minutes_median: null, ci_jobs: 0, method };
  if (!useGitHub) return { ...none, reason: '--no-github' };
  if (!prs) return { ...none, reason: 'GitHub unavailable: gh missing or not authenticated, or not a GitHub repository' };
  const toReview = [];
  const toMerge = [];
  let reviewed = 0;
  for (const p of prs) {
    const created = Date.parse(p.createdAt);
    const merged = Date.parse(p.mergedAt);
    const author = p.author?.login || null;
    const times = (Array.isArray(p.reviews) ? p.reviews : [])
      .filter((r) => r.submittedAt && (!author || r.author?.login !== author))
      .map((r) => Date.parse(r.submittedAt))
      .filter((t) => !Number.isNaN(t));
    if (!times.length) continue;
    reviewed++;
    const first = Math.min(...times);
    if (first >= created) toReview.push((first - created) / 3600000);
    const before = times.filter((t) => t <= merged);
    if (before.length) toMerge.push((merged - Math.max(...before)) / 3600000);
  }
  const reasons = [];
  if (!prs.length) reasons.push('no PR merged in the window');
  else if (!prs.some((p) => Array.isArray(p.reviews))) reasons.push('GitHub returned no reviews field (gh pr list --json reviews failed: an older gh, or the query was too heavy)');
  else if (!reviewed) reasons.push('no merged PR was reviewed on GitHub by another account');
  // CI queue: the Actions API (`{owner}/{repo}` is filled in by gh from the current repository).
  const runs = ghJson(['api', `repos/{owner}/{repo}/actions/runs?status=completed&per_page=10&created=>=${from.toISOString().slice(0, 10)}`], root);
  const queue = [];
  if (!runs || !Array.isArray(runs.workflow_runs)) reasons.push('ci: GitHub Actions API unavailable');
  else {
    for (const run of runs.workflow_runs.slice(0, 10)) {
      const jobs = ghJson(['api', `repos/{owner}/{repo}/actions/runs/${run.id}/jobs?per_page=100`], root);
      for (const j of jobs?.jobs || []) {
        const q = (Date.parse(j.started_at) - Date.parse(j.created_at)) / 60000;
        if (Number.isFinite(q) && q >= 0) queue.push(q);
      }
    }
    if (!queue.length) reasons.push('ci: no completed GitHub Actions job in the window');
  }
  return {
    pr_to_first_review_hours_median: round(median(toReview)),
    review_to_merge_hours_median: round(median(toMerge)),
    prs: prs.length,
    reviewed_prs: reviewed,
    ci_queue_minutes_median: round(median(queue)),
    ci_jobs: queue.length,
    method,
    reason: reasons.length ? reasons.join('; ') : null,
  };
}

// Cost per feature, fix… end to end (ledger.mjs): the most expensive items and the median per kind.
export function workItems(root, from, config = loadConfig(root)) {
  const entries = readLedger(root).filter((e) => Date.parse(e.at) >= from.getTime());
  if (!entries.length) return null;
  const pricing = pricingOf(config);
  const items = itemCosts(entries, pricing);
  const unattributed = items.find((i) => i.item === 'unattributed');
  const total = items.reduce((n, i) => n + i.tokens, 0);
  return {
    items: items.length - (unattributed ? 1 : 0),
    by_kind: costByKind(items),
    top: items.filter((i) => i.item !== 'unattributed').slice(0, 5).map(({ item, kind, title, cost, tokens, sessions }) => ({ item, kind, title, cost, tokens, sessions })),
    unattributed_share: total && unattributed ? Math.round((unattributed.tokens / total) * 100) / 100 : 0,
    unit: pricing.unit,
    ...(pricing.deprecated ? { deprecated: pricing.deprecated } : {}),
    method:
      'every turn in this repo on this machine (Stop hook, ledger.jsonl in the shared state) charged to the branch\'s Jira key, ' +
      'otherwise the branch; cost = tokens per model family and token type (input, cache write, cache read, output) × ' +
      (pricing.unit === '$' ? 'Anthropic API list prices in $ (cost.prices overrides them)' : 'review.cost_weights (deprecated, relative units)'),
  };
}

export function readFriction(root) {
  let lines = [];
  try {
    lines = readFileSync(stateFile(root, FRICTION), 'utf8').split('\n').filter(Boolean);
  } catch {
    return [];
  }
  return lines
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter((e) => e && e.gate && e.kind && !Number.isNaN(Date.parse(e.at)));
}

// What the guard rails cost: every stop logged by the gates (friction.jsonl, shared state), and what
// lifted it. The question: are the gates catching real problems, or taxing the work?
export function friction(root, from) {
  const events = readFriction(root).filter((e) => Date.parse(e.at) >= from.getTime()).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  if (!events.length) return null;
  const count = (pred) => events.filter(pred).length;
  const tally = (list, key) => list.reduce((o, e) => ((o[e[key] ?? 'other'] = (o[e[key] ?? 'other'] || 0) + 1), o), {});

  // Time stopped on push: from the first stop on a branch (Claude asked the user) to the next review
  // recorded on it. A stop never lifted in the window counts as still waiting.
  const stops = (e) => e.gate === 'push' && e.kind === 'asked';
  const waitedMinutes = [];
  const open = new Map();
  for (const e of events.filter((x) => x.gate === 'push')) {
    if (stops(e) && !open.has(e.branch)) open.set(e.branch, Date.parse(e.at));
    if (e.kind === 'review_recorded' && open.has(e.branch)) {
      waitedMinutes.push((Date.parse(e.at) - open.get(e.branch)) / 60000);
      open.delete(e.branch);
    }
    // Pushed without a review: the user's choice ends the wait too.
    if (e.kind === 'skip_confirm') open.delete(e.branch);
  }
  const stopped = events.filter(stops);
  const recorded = count((e) => e.kind === 'review_recorded');
  // The user chose "Push without a review" and Claude Code's prompt asked them to confirm it.
  const skipped = count((e) => e.gate === 'push' && e.kind === 'skip_confirm');
  const quality = events.filter((e) => e.gate === 'quality');
  const checks = {};
  for (const e of quality.filter((x) => x.kind === 'blocked')) for (const c of e.checks || []) checks[c] = (checks[c] || 0) + 1;
  return {
    events: events.length,
    push: {
      stopped: stopped.length,
      pushed_without_review: skipped,
      by_reason: tally(stopped, 'reason'),
      unblocked_median_minutes: round(median(waitedMinutes), 0),
      still_waiting: open.size,
      // Share of pushes that went out without a review (a declined prompt included) rather than after
      // one: a rising share means the review is felt as a tax.
      skip_share: recorded + skipped ? round(skipped / (recorded + skipped), 2) : null,
      // Risk tiers (1.6.0): reviewed pushes of critical work the person was asked to confirm (refused when
      // nobody could be asked: bypass mode), and exploration pushes let out without a review under the
      // larger ceiling.
      critical_confirm: count((e) => e.gate === 'push' && e.kind === 'critical_confirm'),
      critical_refused: count((e) => e.gate === 'push' && e.kind === 'critical_refused'),
      exploration_unreviewed: count((e) => e.gate === 'push' && e.kind === 'exploration_unreviewed'),
    },
    reviews_recorded: recorded,
    quality: { blocked: count((e) => e.gate === 'quality' && e.kind === 'blocked'), released: count((e) => e.gate === 'quality' && e.kind === 'released'), escalated: count((e) => e.gate === 'quality' && e.kind === 'escalated'), by_check: checks },
    secrets: { refused: count((e) => e.gate === 'secrets' && e.kind === 'refused'), no_verify: count((e) => e.gate === 'secrets' && e.kind === 'no_verify') },
    // The gates against the agent grading its own work: how often it tried to move the goalposts or lower a
    // check, and how often you let it (confirm_asked: Claude Code's prompt reached you).
    contract: {
      asked: count((e) => e.gate === 'contract' && e.kind === 'asked'),
      confirm_asked: count((e) => e.gate === 'contract' && e.kind === 'confirm_asked'),
      refused: count((e) => e.gate === 'contract' && e.kind === 'refused'),
      by_contract: tally(events.filter((e) => e.gate === 'contract' && e.kind === 'asked'), 'contract'),
    },
    weakening: {
      asked: count((e) => e.gate === 'weakening' && e.kind === 'asked'),
      confirm_asked: count((e) => e.gate === 'weakening' && e.kind === 'confirm_asked'),
      refused: count((e) => e.gate === 'weakening' && e.kind === 'refused'),
      stop_blocked: count((e) => e.gate === 'weakening' && e.kind === 'stop_blocked'),
      // a command that wrote an analysed file and committed it in one call: asked to commit apart
      separate: count((e) => e.gate === 'weakening' && e.kind === 'separate'),
      // First stops only: a retry (confirm_asked, refused) is the same findings again.
      by_kind: events.filter((e) => e.gate === 'weakening' && ['asked', 'stop_blocked'].includes(e.kind)).flatMap((e) => e.kinds || []).reduce((o, k) => ((o[k] = (o[k] || 0) + 1), o), {}),
    },
    other_refusals: tally(events.filter((e) => e.gate === 'state'), 'gate'),
    // Bash commands a gate could not read within its budget, blocked rather than let through, by gate.
    unreadable: tally(events.filter((e) => e.kind === 'unreadable'), 'gate'),
    method:
      'stops logged by the Kaizen hooks on this machine (friction.jsonl in the shared state); time stopped = first push stop on a ' +
      'branch → next review recorded on it; skip share = pushes without a review (a declined prompt included) / (reviews + those)',
  };
}
