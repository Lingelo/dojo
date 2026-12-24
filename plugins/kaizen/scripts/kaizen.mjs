#!/usr/bin/env node
// Kaizen — the engine's CLI, used by Kaizen's four skills and its hooks. The workflow itself (spec, plan,
// build, test, review, ship) is agent-skills': Kaizen holds the gates around it, keeps the learnings,
// follows pull requests and measures.
//
//   node kaizen.mjs status [--json]              where the repo stands, and the next command (with models.enabled,
//                                                 the session to open for it, and /kaizen:build-fork with build_fork)
//   node kaizen.mjs root                         deliverable paths (JSON)
//   node kaizen.mjs init [--docs-root d] [--language en]   creates .kaizen/config.json and docs/learnings/
//   node kaizen.mjs config                       effective configuration (JSON)
//   node kaizen.mjs detect                       stack and verification commands (JSON)
//   node kaizen.mjs verify [--only test,lint] [--json]     runs the checks (exit 1 if red)
//   node kaizen.mjs doctor [--in-skill] [--json] [--strict]   are the guard rails on? exit 1 with --strict
//   node kaizen.mjs install settings             kaizen@dojo declared for every clone
//   node kaizen.mjs gate status | off             quality gate of this session (on by itself when code is edited)
//   node kaizen.mjs review status | check
//                                                 reviewed state per branch, required before git push; the review
//                                                 is agent-skills' and records itself
//   node kaizen.mjs secrets scan [--staged | --base <ref>] [--json]   possible secrets in the changes (exit 1 if any)
//   node kaizen.mjs weakening scan [--staged | --base <ref>] [--json]   changes that weaken verification (exit 1 if any)
//   node kaizen.mjs contract status | open | close   the frozen contract: what is frozen; open/close it (the user's, from a terminal)
//   node kaizen.mjs learn suggest [--json] [--since 90d]   learning candidates from the friction, the reviews and the inbox (never written)
//   node kaizen.mjs learn decide <id…> --outcome written --learning <path> | --outcome dropped --reason "…"   what was done with them
//   node kaizen.mjs evals reviewer list | run [--model m] [--repeat n] [--judge m] … | compare <a.json> <b.json> | build-from-repo [--since 365d] …
//                                                 the reviewer measured on real past bugs: recall and noise (run: real model calls)
//   node kaizen.mjs learnings search <words…> [--limit 8] [--json] | validate [files…] | list [--retire] | stats
//   node kaizen.mjs metrics [--since 90d] [--no-github]   approximated DORA metrics, learnings reuse, friction, cost
//   node kaizen.mjs cost [item | current] [--since 90d] [--json]   what each feature or fix cost, end to end
//   node kaizen.mjs criteria [--json] [--run]    the criteria and their verify commands; --run runs them (exit 1 if one fails)
//   node kaizen.mjs evidence [--json] [--base <ref>]   what a factory checks before the PR (kaizen.evidence/1; exit 0 ready, 3 not)
//   node kaizen.mjs pr snapshot|watch|mark|threads|reply|resolve|comment|update-branch|overlap …   PR follow-up (pr.mjs)

import { mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';
import * as prmod from './pr.mjs';
import { hintedFiles, isSpecFile, readAgentSkills, riskOf } from './agentskills.mjs';
import { computeMetrics, parseSince, workItems } from './metrics.mjs';
import { itemCosts, pricingOf, readLedger, workItem } from './ledger.mjs';
import { declarePlugin, doctor, formatDoctor } from './doctor.mjs';
import { evidence, formatEvidence } from './evidence.mjs';
import { criteriaReport, formatCriteria, runCriteria } from './criteria.mjs';
import { isEmpty, loadLearnings, searchLearnings, termsOf, validateLearning } from './learnings.mjs';
import { decide, formatSuggestions, suggestions } from './learn.mjs';
import { formatFindings, scan as scanSecrets } from './secrets.mjs';
import { collectChanges, findWeakening, formatWeakening } from './weakening.mjs';
import { contractStatus, setPhase } from './contract.mjs';
import { checkPush, currentBranch, practicesOf, reviewHolds, reviewStatus } from './review-state.mjs';
import { DEFAULT_CONFIG, changedFiles, defaultBranch, detectStack, diffBase, docsRoot, git, launchFor, loadConfig, readState, repoRoot, runVerify, stateDir, stateDirs, stateFile, verifyCommands, walkMarkdown } from './lib.mjs';

const argv = process.argv.slice(2);
const flags = {};
const positional = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a.startsWith('--')) {
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags[key] = next;
      i++;
    } else flags[key] = true;
  } else positional.push(a);
}

function die(msg, code = 2) {
  process.stderr.write(`kaizen: ${msg}\n`);
  process.exit(code);
}

function out(value) {
  process.stdout.write(typeof value === 'string' ? `${value}\n` : `${JSON.stringify(value, null, 2)}\n`);
}

function requireRepo() {
  const root = repoRoot();
  if (!root) die('no git repository here — Kaizen stores its deliverables in the repo.');
  return root;
}

// Paths shown POSIX-style, including on Windows: git, Node and the skills accept them as is.
const rel = (root, p) => relative(root, p).split(sep).join('/') || '.';

function paths(root) {
  const docs = docsRoot(root, loadConfig(root));
  return {
    repo: root,
    docs_root: rel(root, docs),
    learnings: rel(root, join(docs, 'learnings')),
    config_file: existsSync(join(root, '.kaizen', 'config.json')) ? '.kaizen/config.json' : null,
  };
}

function cmdInit(root) {
  const dir = join(root, '.kaizen');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'config.json');
  const created = [];
  if (!existsSync(file)) {
    const config = {
      docs_root: flags['docs-root'] || DEFAULT_CONFIG.docs_root,
      language: flags.language || DEFAULT_CONFIG.language,
      verify: {},
      gate: DEFAULT_CONFIG.gate,
      review: { require_before_push: DEFAULT_CONFIG.review.require_before_push },
    };
    writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
    created.push('.kaizen/config.json');
  }
  const docs = docsRoot(root);
  for (const sub of ['learnings']) {
    const d = join(docs, sub);
    if (!existsSync(d)) {
      mkdirSync(d, { recursive: true });
      writeFileSync(join(d, '.gitkeep'), '');
      created.push(rel(root, d));
    }
  }
  // config.local.json stays personal.
  const gi = join(root, '.gitignore');
  const line = '.kaizen/config.local.json';
  const current = existsSync(gi) ? readFileSync(gi, 'utf8') : '';
  if (!current.split(/\r?\n/).includes(line)) {
    writeFileSync(gi, `${current}${current && !current.endsWith('\n') ? '\n' : ''}${line}\n`);
    created.push('.gitignore (+ .kaizen/config.local.json)');
  }
  out({ created, ...paths(root), detected: detectStack(root) });
}

function cmdVerify(root) {
  const results = runVerify(root, { only: flags.only });
  if (flags.json) out(results);
  else if (!results.length) out('No verification command detected or configured (.kaizen/config.json → verify).');
  else {
    for (const r of results) {
      out(`${r.ok ? '✔' : '✘'} ${r.name.padEnd(10)} ${r.command}  (${r.seconds}s)`);
      if (!r.ok) out(r.output.split('\n').map((l) => `    ${l}`).join('\n'));
    }
  }
  process.exit(results.every((r) => r.ok) ? 0 : 1);
}

// ---------------------------------------------------------------------------
// learnings
// ---------------------------------------------------------------------------

function cmdLearnings(root, sub) {
  if (sub === 'validate') {
    const files = positional.slice(2).length ? positional.slice(2).map((f) => resolve(f)) : walkMarkdown(join(docsRoot(root), 'learnings'));
    let bad = 0;
    for (const f of files) {
      const errors = validateLearning(f);
      if (errors.length) {
        bad++;
        out(`✘ ${rel(root, f)}\n${errors.map((e) => `    - ${e}`).join('\n')}`);
      } else out(`✔ ${rel(root, f)}`);
    }
    if (!files.length) out('No learning to validate.');
    process.exit(bad ? 1 : 0);
  }
  const all = loadLearnings(root);
  if (sub === 'stats') {
    const count = (k) => all.reduce((acc, l) => ((acc[l.data[k] || '?'] = (acc[l.data[k] || '?'] || 0) + 1), acc), {});
    return out({ total: all.length, by_problem_type: count('problem_type'), by_component: count('component'), by_module: count('module') });
  }
  if (sub === 'search') {
    const terms = termsOf(positional.slice(2).join(' '));
    if (!terms.length) die('usage: learnings search <keywords…>');
    const found = searchLearnings(root, terms, { limit: Number(flags.limit || 8), all });
    if (flags.json) out(found);
    else if (!found.length) out(`No learning matches (${all.length} in total).`);
    else for (const r of found) out(`${String(r.score).padStart(5)}  ${r.path}  — ${r.title} [${r.problem_type}, ${r.module}]`);
    return;
  }
  if (sub === 'list') {
    // --retire: only the learnings declaring a retirement condition, for /kaizen:learn prune.
    const listed = flags.retire ? all.filter((l) => !isEmpty(l.data.retire_when)) : all;
    return out(listed.map((l) => ({ path: l.rel, title: l.data.title, problem_type: l.data.problem_type, module: l.data.module, date: l.data.date, ...(isEmpty(l.data.retire_when) ? {} : { retire_when: l.data.retire_when }) })));
  }
  die('usage: learnings search <words…> | validate [files…] | list [--retire] | stats');
}

// ---------------------------------------------------------------------------
// status — where the repo stands (read by /kaizen)
// ---------------------------------------------------------------------------

function repoStatus(root) {
  const config = loadConfig(root);
  const initialized = existsSync(join(root, '.kaizen', 'config.json'));
  const branch = currentBranch(root);
  const def = defaultBranch(root);
  const base = diffBase(root);
  const ahead = base ? Number(git(root, ['rev-list', '--count', `${base}..HEAD`], { allowFail: true }) || 0) : 0;
  const dirty = (git(root, ['status', '--porcelain'], { allowFail: true }) || '').split('\n').filter(Boolean).length;
  let learnings = 0;
  try {
    learnings = walkMarkdown(join(docsRoot(root, config), 'learnings')).length;
  } catch {}
  const as = readAgentSkills(root);
  const tasks = as.tasks ? { path: as.tasks.path, done: as.tasks.list.filter((t) => t.done).length, total: as.tasks.list.length, next: as.tasks.next ? `Task ${as.tasks.next.n}: ${as.tasks.next.title}` : null } : null;
  const gate = readState(root, 'gate.json', null);
  const review = initialized && branch ? reviewStatus(root) : null;

  // Code changed on the branch: agent-skills' planning files (the specs, tasks/) are not code to review.
  const planning = (f) => isSpecFile(f) || /^tasks\//.test(f);
  const changed = branch && branch !== def ? changedFiles(root, base) : [];
  const code = changed.filter((f) => !planning(f)).length;
  // The risk tier (1.6.0): the spec's line, the files the hints point at below critical, the practices a
  // critical change calls for and whether the review hook saw them run on this branch.
  const rk = riskOf(root, config, as);
  const practices = practicesOf(root);
  const hinted = rk.tier === 'critical' ? [] : hintedFiles(changed, config.risk.hints);
  const missingPractices = rk.tier === 'critical' && as.plan ? ['doubt', 'security'].filter((p) => !practices[p]) : [];
  // A follow-up change waiting for its plan: an active delta spec the plan was not generated from — the
  // check agent-skills' /build auto makes before it builds (`Source spec:`).
  const active = (as.deltas || []).filter((d) => d.active);
  const unplanned = active.length && !active.some((d) => d.path === as.plan?.source);

  // Next step: the first situation that applies — the cycle's order: spec, plan, build, review, ship.
  const next = [];
  const say = (command, why) => next.push({ command, why });
  if (!initialized) say('/kaizen:setup', 'Kaizen is not initialized in this repo');
  const PRACTICE = {
    doubt: ['/kaizen:doubt', `risk critical (${rk.spec || 'risk.default'}): cross-examine tasks/plan.md before it stands — the doubt skill has not run on ${branch || 'this checkout'}`],
    security: ['/kaizen:security', `risk critical: audit what the change touches (untrusted input, authentication, secrets, data) — the security skill or the kaizen:security-auditor persona has not run on ${branch || 'this checkout'}`],
  };
  const gateRed = Boolean(gate?.active && gate.blocks);
  if (gateRed) say('make the checks green', `the quality gate stopped the last turn${gate.blocks > 1 ? ` ${gate.blocks} times` : ''} (\`node $K verify\`; \`gate off\` only if the failure is outside the task)`);
  // Risk critical: the practices it calls for come first once a plan exists, then the cycle goes on.
  else for (const p of missingPractices) say(...PRACTICE[p]);
  if (gateRed) {
    // the quality gate first, alone
  } else if (tasks && tasks.done < tasks.total) say('/kaizen:build', `${tasks.done}/${tasks.total} tasks done in ${tasks.path}, next: ${tasks.next}`);
  else if (unplanned && active.length > 1) say('/kaizen:plan', `${active.length} delta specs not implemented (${active.map((d) => d.path).join(', ')}): choose the change to plan first`);
  else if (unplanned) say('/kaizen:plan', `${active[0].path} (delta spec, ${active[0].status || 'no Status line'}) has no plan yet${as.plan ? `: tasks/plan.md comes from ${as.plan.source || 'a spec it does not name'}` : ''}`);
  // No tasks/todo.md but a plan: its tasks live in the tracker the project names (agent-skills 0.6.18).
  else if (as.spec && !as.tasks && !as.plan) say('/kaizen:plan', `${as.spec.path} has no task list yet`);
  else if (code) {
    // Already pushed as reviewed (the upstream is HEAD): what is left is the PR and its follow-up.
    const pushed = !dirty && git(root, ['rev-parse', '@{u}'], { allowFail: true }) === git(root, ['rev-parse', 'HEAD'], { allowFail: true });
    const holds = reviewHolds(review?.review);
    if (review?.review && review.push.allowed && ahead && pushed) say('/kaizen:watch', `branch ${branch} reviewed and pushed: open the PR if it is not (gh pr create), then follow it until it looks ready`);
    else if (review?.review && review.push.allowed && ahead && !dirty && !holds) say('/kaizen:ship', `branch ${branch} reviewed (${review.push.reason}): push, open the PR, then /kaizen:watch`);
    else say('/kaizen:review', `branch ${branch}: ${review?.review ? (review.push.allowed && holds) || review.push.reason : 'changes not reviewed yet'}${dirty ? ' (uncommitted included)' : ''}`);
  }
  // Learning candidates (1.7.0): after the cycle's command (next[0] stays the cycle's), before the next spec
  // when the cycle is done; not while the quality gate is red. A failure to read them never breaks status.
  let candidates = initialized ? null : 0;
  try {
    if (initialized) candidates = suggestions(root, { withCommits: false }).candidates.length;
  } catch {} // null: they could not be read

  if (candidates && !gateRed) say('/kaizen:learn', `${candidates} learning candidate(s) from the gates' friction, the reviews and the inbox (\`kaizen learn suggest\`): keep what passes the durability test`);
  if (initialized && !next.some((n) => n.command !== '/kaizen:learn')) say('/kaizen:spec <what to build>', 'the next feature: spec, plan, build, review, ship (a bug → /kaizen:test with its reproduction)');
  // models.enabled: the session to open for it — advice, the user keeps the choice of model.
  // With models.build_fork, /kaizen:build also has its forked variant: one task on Sonnet, in this session.
  for (const n of next) {
    const launch = launchFor(n.command, config);
    if (launch) n.launch = launch;
    if (launch && n.command === '/kaizen:build' && config.models.build_fork === true) n.fork = '/kaizen:build-fork';
  }
  const dirs = stateDirs(root);
  return {
    // A contract for orchestrators (docs/reference/cli.md): next[0].command is the command to run, next[].why
    // the reason; `state` the folders in use.
    schema: 'kaizen.status/1',
    repo: basename(root),
    branch,
    default_branch: def,
    ahead_of_base: ahead,
    uncommitted_files: dirty,
    initialized,
    agent_skills: { spec: as.spec?.path || null, deltas: active.map((d) => d.path), plan: as.plan?.path || null, tasks, constraints: as.constraints?.path || null },
    learnings,
    gate: { active: Boolean(gate?.active), blocks: gate?.blocks || 0, since: gate?.since || null },
    review: review ? { verdict: review.review?.verdict || null, depth: review.review?.depth || null, push_allowed: review.push.allowed, reason: review.push.reason } : null,
    state: { shared: dirs.shared, branch: dirs.branch, worktree: dirs.worktree, inbox: stateFile(root, 'inbox') },
    learn: { candidates },
    risk: {
      tier: rk.tier,
      declared: rk.declared,
      invalid: rk.invalid,
      spec: rk.spec,
      // exploration: the lines the push may carry without a review.
      unreviewed_ceiling: rk.tier === 'critical' ? 0 : Math.round(Number(config.review.max_unreviewed_lines ?? 80) * (rk.tier === 'exploration' ? Math.max(1, Number(config.risk.exploration_factor) || 1) : 1)),
      hints: hinted,
      practices: { doubt: practices.doubt?.at || null, security: practices.security?.at || null },
    },
    next,
  };
}

function cmdStatus(root) {
  const st = repoStatus(root);
  if (flags.json) return out(st);
  const yes = (b) => (b ? '✔' : '✘');
  out(`Kaizen — ${st.branch || 'detached HEAD'}${st.ahead_of_base ? ` (+${st.ahead_of_base} commit(s))` : ''}${st.uncommitted_files ? `, ${st.uncommitted_files} modified file(s)` : ''}`);
  out(`  ${yes(st.initialized)} initialized · ${st.learnings} learning(s)`);
  const a = st.agent_skills;
  out(`  · agent-skills: ${[a.spec, ...a.deltas.map((d) => `${d} (delta)`), a.plan, a.tasks && `${a.tasks.path} ${a.tasks.done}/${a.tasks.total}`, a.constraints].filter(Boolean).join(' · ') || 'no SPEC.md, tasks/ nor CONSTRAINTS.md yet'}`);
  const rk = st.risk;
  const tierWhy = { exploration: `the push needs no review within ${rk.unreviewed_ceiling} unreviewed lines`, routine: `a review within ${rk.unreviewed_ceiling} lines of HEAD before the push`, critical: 'a review covering HEAD, your confirmation on every push, every criterion proven by its verify' };
  out(`  · risk ${rk.tier} (${rk.declared ? rk.spec : rk.invalid !== null ? `invalid in ${rk.spec}` : 'risk.default'}): ${tierWhy[rk.tier]}`);
  if (rk.invalid !== null) out(`  ⚠ ${rk.spec}: Risk "${rk.invalid}" is not a tier (exploration, routine, critical) — applied as critical`);
  if (rk.hints.length) out(`  ⚠ risk ${rk.tier}, but the branch changes ${rk.hints.slice(0, 5).join(', ')}${rk.hints.length > 5 ? ` and ${rk.hints.length - 5} more` : ''} (risk.hints): if it handles authentication, payment, credentials or personal data, the spec should say Risk: critical`);
  if (st.gate.active) out(`  ⚠ quality gate on since ${st.gate.since}${st.gate.blocks ? ` (${st.gate.blocks} block(s))` : ''}`);
  if (st.review) out(`  ${yes(st.review.push_allowed)} push: ${st.review.reason}`);
  out('\nNext:');
  for (const n of st.next) {
    out(`  → ${n.command} — ${n.why}`);
    if (n.launch) out(`    in a fresh session: ${n.launch.command} (models.${n.launch.phase}; SPEC.md and tasks/ carry the context)`);
    if (n.fork) out(`    or in this session: ${n.fork} (one task, forked on Sonnet; not for auto)`);
  }
}

// ---------------------------------------------------------------------------

const [cmd, sub] = positional;
try {
  switch (cmd) {
    case 'status':
      cmdStatus(requireRepo());
      break;
    case 'root':
      out(paths(requireRepo()));
      break;
    case 'init':
      cmdInit(requireRepo());
      break;
    case 'config':
      out(loadConfig(requireRepo()));
      break;
    case 'detect':
      out(verifyCommands(requireRepo()));
      break;
    case 'verify':
      cmdVerify(requireRepo());
      break;
    case 'doctor': {
      const r = doctor(requireRepo(), { inSkill: !!flags['in-skill'] });
      out(flags.json ? r : formatDoctor(r));
      if (flags.strict && r.status !== 'ok') process.exit(1);
      break;
    }
    case 'install': {
      const root = requireRepo();
      if (sub === 'settings') out(declarePlugin(root));
      else die('usage: install settings');
      break;
    }
    case 'gate': {
      const root = requireRepo();
      const file = stateFile(root, 'gate.json');
      if (sub === 'status') out(existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { active: false });
      else if (sub === 'off') {
        rmSync(file, { force: true });
        out({ active: false });
      } else die('usage: gate status | off   (the gate turns itself on when code is edited)');
      break;
    }
    case 'learn': {
      // The learning loop's input (1.7.0): candidates, never a learning written; and the decisions on them.
      const root = requireRepo();
      const since = typeof flags.since === 'string' ? flags.since : '90d';
      if (sub === 'suggest') {
        const unknown = Object.keys(flags).filter((f) => !['json', 'since'].includes(f));
        if (unknown.length || positional.length > 2) die(`learn suggest: ${unknown.length ? `unknown option(s) ${unknown.map((f) => `--${f}`).join(', ')}` : `unexpected argument "${positional[2]}"`} (usage: learn suggest [--json] [--since 90d])`);
        const r = suggestions(root, { since });
        out(flags.json ? r : formatSuggestions(r));
        break;
      }
      if (sub === 'decide') {
        const unknown = Object.keys(flags).filter((f) => !['outcome', 'learning', 'reason'].includes(f));
        if (unknown.length) die(`learn decide: unknown option(s) ${unknown.map((f) => `--${f}`).join(', ')}`);
        try {
          out(decide(root, positional.slice(2), { outcome: flags.outcome, learning: typeof flags.learning === 'string' ? flags.learning : null, reason: typeof flags.reason === 'string' ? flags.reason : null }));
        } catch (e) {
          die(e.message);
        }
        break;
      }
      die('usage: learn suggest [--json] [--since 90d] | learn decide <id…> --outcome written --learning <path> | --outcome dropped --reason "…"');
      break;
    }
    case 'evals': {
      // The reviewer evaluation (1.7.0): real model calls for `run` — never in CI.
      const usage = 'usage: evals reviewer list [--cases <dir>] | run [--cases <dir>] [--only a,b] [--model m] [--effort e] [--repeat n] [--judge <model>] [--repo <path>] [--out <file>] [--json] | compare <before.json> <after.json> [--json] | build-from-repo [--since 365d] [--limit 20] [--clean 5] [--max-lines 300] [--strip-comments] [--out <dir>]';
      const action = positional[2];
      if (sub !== 'reviewer' || !action) die(usage);
      const h = await import('../evals/reviewer/harness.mjs');
      const ALLOWED = { list: ['cases', 'json'], run: ['cases', 'only', 'model', 'effort', 'repeat', 'judge', 'repo', 'out', 'json'], compare: ['json'], 'build-from-repo': ['since', 'limit', 'clean', 'max-lines', 'strip-comments', 'out'] };
      if (!ALLOWED[action]) die(usage);
      const unknown = Object.keys(flags).filter((f) => !ALLOWED[action].includes(f));
      if (unknown.length) die(`evals reviewer ${action}: unknown option(s) ${unknown.map((f) => `--${f}`).join(', ')} (${usage})`);
      for (const [k, v] of Object.entries(flags)) if (v === true && !['json', 'strip-comments'].includes(k)) die(`evals reviewer ${action}: --${k} needs a value`);
      const num = (k, d) => {
        if (flags[k] === undefined) return d;
        const n = Number(flags[k]);
        if (!Number.isInteger(n) || n < (k === 'clean' ? 0 : 1)) die(`evals reviewer ${action}: --${k} expects a whole number`);
        return n;
      };
      const casesDir = flags.cases ? resolve(flags.cases) : h.CASES;
      if (action === 'list') {
        const cases = h.loadCases(casesDir);
        if (flags.json) out(cases.map(({ diff, dir, ...c }) => c));
        else for (const c of cases) out(`${c.errors.length ? '✘' : '✔'} ${c.id} (${c.kind}${c.draft ? ', draft' : ''})${c.errors.length ? `\n${c.errors.map((e) => `    - ${e}`).join('\n')}` : ''}`);
        process.exit(cases.some((c) => c.errors.length) ? 1 : 0);
      }
      if (action === 'compare') {
        const [a, b] = positional.slice(3);
        if (!a || !b) die(usage);
        const read = (f) => {
          try {
            return JSON.parse(readFileSync(f, 'utf8'));
          } catch (e) {
            die(`evals reviewer compare: ${f}: ${e.message}`);
          }
        };
        const c = h.compareRuns(read(a), read(b));
        out(flags.json ? c : h.formatCompare(c));
        process.exit(c.regressions.length ? 1 : 0);
      }
      const root = requireRepo();
      if (action === 'build-from-repo') {
        const r = h.buildFromRepo(root, { since: typeof flags.since === 'string' ? flags.since : '365d', limit: num('limit', 20), clean: num('clean', 5), maxLines: num('max-lines', 300), stripComments: Boolean(flags['strip-comments']), ...(flags.out ? { out: resolve(flags.out) } : {}) });
        out({ ...r, out: rel(root, r.out), next: r.written.length ? 'curate each case (description, expect.files, expect.terms; drop draft), then: kaizen evals reviewer run --cases <out>' : null });
        break;
      }
      // run
      const only = typeof flags.only === 'string' ? flags.only.split(',').map((s) => s.trim()).filter(Boolean) : null;
      const cases = h.loadCases(casesDir, { only });
      const bad = cases.filter((c) => c.errors.length);
      if (bad.length) die(`evals reviewer run: invalid case(s) ${bad.map((c) => `${c.id} (${c.errors[0]})`).join('; ')} — kaizen evals reviewer list`);
      if (!cases.length) die('evals reviewer run: no case to run');
      const opts = { model: flags.model || null, effort: flags.effort || null, repeat: num('repeat', 1), judge: flags.judge || null, repo: flags.repo ? resolve(flags.repo) : null };
      if (!flags.json) process.stderr.write(`kaizen: reviewing ${cases.length} case(s) × ${opts.repeat} with kaizen:code-reviewer (real model calls)…\n`);
      const results = await h.runEval(cases, { ...opts, log: (r) => !flags.json && process.stderr.write(`  ${r.id} #${r.run}: ${r.error ? `error — ${r.error}` : r.kind === 'bug' ? (r.found ? 'found' : 'missed') : `${r.serious} Critical/Required`} (${r.seconds}s)\n`) });
      const rep = h.report(results, { ...opts, casesDir });
      const file = flags.out ? resolve(flags.out) : join(stateDir(root, 'shared'), 'evals', `reviewer-${rep.at.replace(/[:.]/g, '-')}.json`);
      mkdirSync(join(file, '..'), { recursive: true });
      writeFileSync(file, `${JSON.stringify(rep, null, 2)}\n`);
      out(flags.json ? { ...rep, file } : `${h.formatReport(rep)}\n  results: ${file}`);
      break;
    }
    case 'learnings':
      cmdLearnings(requireRepo(), sub);
      break;
    case 'review': {
      const root = requireRepo();
      if (sub === 'status') out(reviewStatus(root));
      else if (sub === 'check') {
        const res = checkPush(root);
        out(res);
        process.exit(res.allowed ? 0 : 1);
      } else die('usage: review status | review check');
      break;
    }
    case 'secrets': {
      const root = requireRepo();
      if (sub !== 'scan') die('usage: secrets scan [--staged | --base <ref>] [--json]');
      const ignore = loadConfig(root).secrets.ignore;
      const base = typeof flags.base === 'string' ? flags.base : null;
      // Default: everything not yet committed (index, tracked changes, untracked files).
      const scope = base ? { base } : flags.staged ? { staged: true } : { staged: true, worktree: true, untrackedFiles: true };
      const findings = scanSecrets(root, { ...scope, ignore });
      if (flags.json) out({ findings });
      else out(findings.length ? `✘ ${findings.length} possible secret(s):\n${formatFindings(findings)}` : '✔ no secret found');
      process.exit(findings.length ? 1 : 0);
    }
    case 'weakening': {
      // The no-weakening analysis by hand or in CI: the same heuristics as the commit hook.
      const root = requireRepo();
      if (sub !== 'scan') die('usage: weakening scan [--staged | --base <ref>] [--json]');
      const config = loadConfig(root);
      const base = typeof flags.base === 'string' ? flags.base : null;
      const scope = base ? { base } : flags.staged ? { staged: true } : { worktree: true, untrackedFiles: true };
      const findings = findWeakening(collectChanges(root, scope), config);
      if (flags.json) out({ findings });
      else out(findings.length ? `✘ ${findings.length} weakening move(s):\n${formatWeakening(findings)}` : '✔ nothing weakens verification');
      process.exit(findings.length ? 1 : 0);
    }
    case 'contract': {
      // The frozen contract: what is frozen and whether it is open. `open` / `close` are the user's, from a
      // terminal — Claude running `contract open` is refused by the review gate's state protection.
      const root = requireRepo();
      const config = loadConfig(root);
      if (sub === 'open' || sub === 'close') {
        out({ ...setPhase(root, '*', sub === 'open' ? 'open' : 'frozen', 'cli'), scope: 'repository', note: sub === 'open' ? 'open until a session edits code, or `contract close`' : undefined });
        break;
      }
      if (sub && sub !== 'status') die('usage: contract status | open | close');
      out(contractStatus(root, config));
      break;
    }
    case 'cost': {
      // What a feature or a fix cost, end to end: `cost` lists the work items, `cost <item>` details one,
      // `cost current` says what the turns are charged to right now.
      const root = requireRepo();
      const config = loadConfig(root);
      if (sub === 'current') {
        out(workItem(root));
        break;
      }
      const { from } = parseSince(typeof flags.since === 'string' ? flags.since : '90d');
      const pricing = pricingOf(config);
      const items = itemCosts(readLedger(root).filter((e) => Date.parse(e.at) >= from.getTime()), pricing);
      if (sub) {
        const it = items.find((i) => i.item.toLowerCase() === String(sub).toLowerCase() || i.item === `plan:${sub}` || i.item === `branch:${sub}`);
        if (!it) die(`no cost recorded for "${sub}" in the window (kaizen cost lists the work items)`);
        out(it);
        break;
      }
      if (flags.json) {
        out({ items, summary: workItems(root, from, config) });
        break;
      }
      if (!items.length) {
        out('No turn recorded yet: the ledger fills at the end of every turn in this repo (Stop hook).');
        break;
      }
      const k = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : `${Math.round(n / 1000)}k`);
      out(
        pricing.unit === '$'
          ? 'Cost per work item ($ at Anthropic API list prices, per model and token type — an estimate; on a subscription, read it as relative usage)'
          : `Cost per work item (relative units) — ${pricing.deprecated}`,
      );
      for (const it of items.slice(0, 20)) {
        out(`  ${it.item.padEnd(28)} ${it.kind.padEnd(9)} ${String(it.cost).padStart(8)}  ${k(it.tokens).padStart(6)} tokens  ${it.sessions} session(s)${it.title ? `  ${it.title}` : ''}${it.priced_share !== null && it.priced_share < 1 ? `  (${Math.round(it.priced_share * 100)}% priced)` : ''}`);
      }
      for (const [kind, v] of Object.entries(workItems(root, from, config)?.by_kind || {})) out(`  · ${kind}: median ${v.cost_median} over ${v.items} item(s)`);
      break;
    }
    case 'criteria': {
      // Executable criteria (1.6.0): list them, or run every `verify` and record the results (criteria.json).
      const unknown = Object.keys(flags).filter((f) => !['json', 'run'].includes(f));
      if (unknown.length || sub) die(`criteria: ${sub ? `unexpected argument "${sub}"` : `unknown option(s) ${unknown.map((f) => `--${f}`).join(', ')}`} (usage: criteria [--json] [--run])`);
      const root = requireRepo();
      const config = loadConfig(root);
      const r = flags.run ? runCriteria(root, config) : criteriaReport(root, config);
      out(flags.json ? r : formatCriteria(r, { ran: Boolean(flags.run) }));
      process.exit(flags.run && r.criteria.some((c) => c.status === 'fail') ? 1 : 0);
    }
    case 'evidence': {
      // What a factory checks before it accepts the PR: kaizen.evidence/1. Exit 0 ready, 3 not ready.
      // A factory reads the exit code: a mistyped flag (`--bsae`) must not pass for a check against the default base.
      const unknown = Object.keys(flags).filter((f) => !['json', 'base'].includes(f));
      if (unknown.length) die(`evidence: unknown option(s) ${unknown.map((f) => `--${f}`).join(', ')} (usage: evidence [--json] [--base <ref>])`);
      if (flags.base === true || flags.base === '') die('evidence: --base needs a ref (usage: evidence [--json] [--base <ref>])');
      const root = requireRepo();
      // An unset $BASE or a ref that is not there: a usage error, never a silent default or an unread base.
      if (typeof flags.base === 'string' && git(root, ['rev-parse', '--verify', '--quiet', `${flags.base}^{commit}`], { allowFail: true }) === null) die(`evidence: --base ${flags.base}: no such commit`);
      const e = evidence(root, { base: typeof flags.base === 'string' ? flags.base : null });
      out(flags.json ? e : formatEvidence(e));
      process.exit(e.ready ? 0 : 3);
    }
    case 'metrics': {
      const root = requireRepo();
      out(computeMetrics(root, { since: flags.since || '90d', useGitHub: !flags['no-github'] }));
      break;
    }
    case 'pr': {
      const root = requireRepo();
      // PR follow-up is shared state: `watch` may outlive the worktree that opened the PR.
      const stateRoot = stateDir(root, 'shared');
      const opts = {
        pr: flags.pr,
        repo: flags.repo,
        start: Boolean(flags.start),
        budgetSeconds: flags['budget-seconds'],
        settleSeconds: flags['settle-seconds'],
        interval: flags.interval,
        thread: flags.thread,
        comment: flags.comment,
        check: flags.check,
        disposition: flags.disposition,
        note: flags.note,
        bodyFile: flags['body-file'],
        all: Boolean(flags.all),
        base: typeof flags.base === 'string' ? flags.base : undefined,
      };
      if (sub === 'watch') process.exit(await prmod.watch(stateRoot, opts));
      const handlers = {
        snapshot: () => prmod.snapshot(stateRoot, opts),
        mark: () => prmod.mark(stateRoot, opts),
        threads: () => prmod.threads(opts),
        reply: () => prmod.reply(opts),
        resolve: () => prmod.resolveThread(opts),
        comment: () => prmod.comment(opts),
        'update-branch': () => prmod.updateBranch(stateRoot, opts),
        overlap: () => prmod.overlap({ base: opts.base, cwd: root }),
      };
      if (!handlers[sub]) die('usage: pr snapshot|watch|mark|threads|reply|resolve|comment|update-branch|overlap');
      out(handlers[sub]());
      break;
    }
    default:
      out(readFileSync(new URL(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//   ')).map((l) => l.slice(3)).join('\n'));
      if (cmd && cmd !== 'help') process.exit(2);
  }
} catch (err) {
  die(err.message);
}
