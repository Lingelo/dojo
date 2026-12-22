# Spec Delta: Kaizen 1.7.0 — the loop that learns, a measured reviewer, the stops at the forge

Status: active
Risk: routine

> Spec and plan gates approved in advance by Angelo (headless run, 2026-12-22: "vas-y pour tout"): no
> question asked; the decisions below are the author's, each with its trade-off. Step 3 of 3 of
> [SPEC-kaizen-factory.md](SPEC-kaizen-factory.md) (step 1: state, `kaizen evidence`, headless guide;
> step 2: [SPEC-risk-and-criteria.md](SPEC-risk-and-criteria.md), risk tiers and executable criteria).

## Objective

In the author's factory, `/kaizen:learn` was never called (0 learnings), the review was recorded but never
measured, the shell reader of the gates kept growing, and the delivery numbers said little to a solo
developer. This change closes those four gaps without leaving Kaizen's scope (gates, memory, PR follow-up,
measure — up to a pull request that looks ready):

1. **Learnings drawn from the friction** — `kaizen learn suggest` turns what the gates saw into candidates;
   `/kaizen:learn` keeps only the durable ones.
2. **A measured reviewer** — `evals/reviewer/`: real past bugs reintroduced, the `kaizen:code-reviewer`
   persona scored on recall and on noise; `kaizen evals reviewer build-from-repo` builds the cases of any
   project.
3. **The shell reader frozen, the real stops at the forge** — the policy written down, a forge guide with CI
   jobs ready to copy.
4. **Measures that help alone** — `metrics.cost_per_change` and `metrics.waits`.

Users: the developer and the factory that runs Kaizen headless; whoever changes a model, a persona or a
review rule and needs to know whether the review got better or worse.

## Current Behavior

- `/kaizen:learn harvest` lists candidates from the conversation and the branch's commits only; the friction
  log (`friction.jsonl`) is read by `metrics`, never by the learning loop. A headless factory never calls it.
- The quality gate's `blocked` event names the checks, not the failure; the `review_recorded` event has the
  verdict, not the findings; the weakening events name the kinds, not the files.
- `evidence.learnings.candidates` and `evidence.review.findings` are `null` (placeholders of step 1).
- Nothing measures whether the reviewer finds bugs: `evals/run.mjs` checks the skills' behaviour, not the
  review's quality.
- `docs/concepts/gates.md` lists the shell reader's limits (a list that keeps growing); `CLAUDE.md` says
  `shell.mjs` is frozen in one sentence; nothing tells a team what to set up at the forge.
- `metrics` gives the cost per work item (`work_items`), never per change that reached the default branch;
  the waiting times (review, merge, CI queue) are not measured.

## New Behavior

### 1. Learnings drawn from the friction

**What the hooks now record** (fields added to existing friction events; older events lack them):

| Event | New fields |
|---|---|
| `quality.blocked` | `signature` (10 hex: SHA-1 of the failing checks and the first failing line, normalised — ANSI codes, numbers, hex ids, temporary paths and durations removed), `line` (that first failing line, 200 chars at most), `files` (the files the branch changes, 20 at most) |
| `quality.cleared` (new kind) | the gate went green after at least one block: `checks` blocked before, `blocks`, the last `signature` |
| `push.review_recorded` | `head` (the reviewed commit), `findings: { critical, required, optional, nit }`, `titles` (the Critical and Required findings, 160 chars each, 10 at most) |
| `weakening.asked`, `weakening.stop_blocked` | `files` (the files of the findings, 20 at most) |

One parser of a review's text, `findingsOf(text)` (review-state.mjs, beside `verdictOf`), serves the hook,
`evidence.review.findings` and the reviewer evaluation: the sections and labels of agent-skills' template
(`### Critical Issues`, `### Required Changes`, `### Optional`, `### Nits`, or `**Critical** —` lines),
"None" items not counted.

**`kaizen learn suggest [--json] [--since 90d]`** — read-only. Candidates, each with `id`, `source`,
`branch`, `symptom`, `cause` (supposed, labelled so; `null` when nothing points at one), `evidence`
(`events: [{ at, gate, kind }]`, `commits: ["<sha> <subject>"]`, `report` for the inbox), `files`,
`problem_type` (a value of the learnings schema, `learnings.mjs` `SCHEMA`), `resolved` (`true`, `false`, or
`null` when older events cannot say):

| Source | Candidate when | `problem_type` proposed |
|---|---|---|
| `quality` | the quality gate blocked **at least twice with the same signature** on a branch, or **escalated** to a stronger model (`quality.escalated`); events without a signature are grouped by their checks (`confidence: "low"`) | `test_failure` (a `test` check), `build_error` (`build`, `typecheck`), else `developer_experience` |
| `contract` | Claude tried to change a frozen contract file (`contract.asked`), grouped per branch and file | `workflow_issue` |
| `weakening` | the no-weakening gate stopped a change (`asked`, `stop_blocked`), grouped per branch and kinds | `test_failure` (a test kind), else `workflow_issue` |
| `review` | a review with Critical or Required findings, **then a later review on the same branch with fewer** (the fix is proven by the second review); `commits` = the commits between the two reviewed heads | from the findings' words: `security_issue`, `performance_issue`, `test_failure`, else `logic_error` |
| `inbox` | a report in the inbox (below) | its `problem_type` if valid, else from its words, else `logic_error` |

- `resolved`: quality → a `quality.cleared` after the last block (`false` when `released` without it);
  review → always `true`; contract, weakening, inbox → `null`.
- **Ids** are stable: a letter of the source + 8 hex of the SHA-1 of its key (branch and signature, file,
  kinds, the two reviewed heads, the report's name and content).
- **Decisions**: `kaizen learn decide <id…> --outcome written --learning <path>` or `--outcome dropped
  --reason "<why>"` records the decision in `learn-candidates.json` (shared state); a decided candidate is no
  longer suggested. `written` needs the learning file to exist; an unknown id is a usage error (exit 2).
- **The inbox**: `inbox/*.md` in the shared state folder (`<git-common-dir>/kaizen/state/inbox/`, under
  `state.dir` or `KAIZEN_STATE_DIR` when set, `.kaizen/state/inbox/` outside git), where a factory drops defect
  reports **written as a user saw them**. Optional frontmatter: `title`, `files`, `branch`, `severity`,
  `problem_type`. A report that reads like a test scenario (`Scenario:`, or at least two of `Given` / `When` /
  `Then` starting lines) is **skipped with the reason**: the factory's scenarios stay hidden from the
  generator. `status --json` gives the folder (`state.inbox`); the review gate refuses Claude's writes to it,
  like the other state files (a list entry: `shell.mjs` stays frozen).
- **`status`** proposes `/kaizen:learn` when candidates are pending: after the cycle's command when there is
  one, alone (before the next `/kaizen:spec`) when the cycle is done; never while the quality gate is red.
  `status --json` adds `learn: { candidates }`.
- **`evidence.learnings.candidates`**: the number of pending candidates of the branch plus the inbox
  reports whose `branch:` names it. Never part of `ready`.
- **`evidence.review.findings`**: the number of Critical and Required findings of the recorded review
  (`null` for a review recorded before 1.7.0).
- **The `learn` skill** starts `harvest` from `node "$K" learn suggest --json`; the human chooses
  (`multiSelect`). In `mode:auto` (headless, gates pre-approved) it applies the durability test to each
  candidate, writes only those that pass, records every decision with `learn decide`, and its report says why
  each other one was dropped.

### 2. A measured reviewer

`plugins/kaizen/evals/reviewer/` — never run in CI (real model calls); its fixtures, its review parser and
its scoring are tested.

- **A case** is a folder: `case.json` (`id`, `kind`: `bug` or `clean`, `source` — repository, commit,
  subject —, `description` of the bug a reviewer should flag, `expect: { files, terms, min_severity }`) and
  `change.diff` (the change to review). A `bug` case reintroduces a real past bug: the **reverse of a fix's
  non-test files** (the fix's tests would give it away). A `clean` case is a change that was not followed by
  a fix: what the review should let through.
- **Shipped cases**: real `fix` commits of the dojo repository (Kaizen's own bugs, files still present) and
  healthy dojo changes, self-contained (no history needed).
- **`kaizen evals reviewer run [--cases <dir>] [--only <id,…>] [--model m] [--effort e] [--repeat n] [--judge <model>] [--out <file>]`**:
  each case in a temporary folder holding `change.diff`, reviewed by `claude -p --plugin-dir <kaizen>
  --agent kaizen:code-reviewer` (read-only tools), its answer parsed with `findingsOf`. **Found** = a finding
  at `min_severity` or above (`required` by default) naming one of `expect.files` (its base name) and one
  term of every `expect.terms` group; `--judge` also asks a model whether a finding describes the expected
  bug (`FOUND <n>` / `MISSED`), and its answer prevails. Results (`kaizen.reviewer-eval/1`, JSON): per case
  `found`, findings per severity, verdict, cost, seconds; summary `recall` (bugs found / bug runs), `noise`
  (Critical + Required findings per clean run), `false_positive_rate` (clean runs with one or more), cost; with
  `claude --version`, the model asked and the models seen, the SHA-1 of the persona file. Written to `--out`,
  else `<shared state>/evals/reviewer-<timestamp>.json`.
- **`kaizen evals reviewer compare <before.json> <after.json>`**: recall, noise and cost side by side, and
  the cases found before and missed after (regressions) or the reverse. Exit 1 on a regression.
- **`kaizen evals reviewer build-from-repo [--since 365d] [--limit 20] [--clean 5] [--max-lines 300] [--out <dir>]`**:
  in the current repository, a `bug` case per `fix`/`hotfix`/`revert` commit (subject, as `metrics` reads it)
  whose non-test change is 1 to `--max-lines` lines; a `bug` case per learning of the bug track whose commit
  can be found (the commit citing its path, else the one that added it) and changes code; `--clean` healthy
  changes (feature, refactor, perf commits not followed within 7 days by a fix touching their files). The
  cases are drafts (`draft: true`, `expect.terms` empty: file match only) for a person to curate; skipped
  commits and learnings are listed with the reason. Default `--out`: `.kaizen/evals/reviewer/` (the
  project's own cases, committable). Never overwrites a case folder.
- Documented: run it after a change of model, persona or review rule, compare with the last run.

### 3. The shell reader frozen, the stops at the forge

- `docs/concepts/gates.md`: a "Freeze policy" section before the limits — no new reading capability in
  `shell.mjs`; only Critical/Required bugs fixed there (a list entry, such as a protected file name, is not a
  reading capability); the real protection is at the forge and in the factory.
- `CLAUDE.md` (the repository's): the same policy, extended where `shell.mjs` is said frozen.
- New guide `docs/guides/forge.md`: branch protection and required review (GitHub, GitLab); a
  `kaizen weakening scan --base` job ready to copy for **GitHub Actions and GitLab CI** (full history,
  Kaizen pinned to a commit); the `kaizen evidence` check in CI — honest about where it works (the recorded
  review lives in the state of the machine that ran the session: a hosted CI clone has none, so the job runs
  on a runner sharing `KAIZEN_STATE_DIR`, or the factory runs `evidence` before `gh pr create` and posts it);
  the critical tier needs human reviewers (CODEOWNERS on the hinted paths, "Require review from Code
  Owners" / GitLab code-owner approval — the forge cannot read the spec's `Risk:` line).

### 4. Measures that help alone

- **`metrics.cost_per_change`**: each change that reached the default branch in the window, matched to its
  work item in the ledger — the Jira key of its subject, else the branch of its merge (`Merge pull request #n
  from owner/branch`, `Merge branch 'x'`), else the head branch of the GitHub PR whose merge commit it is
  (squash merges) —; its cost is the item's whole cost in the ledger (before the window included). Keys:
  `changes`, `matched`, `unmatched_share`, `usd_median`, `usd_p90`, `by_kind` (`{ changes, usd_median }` per
  kind of the branch prefix), `top` (5), `unit`, `method`, `reason` (why a value is `null`).
- **`metrics.waits`** (from GitHub; `null` values with the `reason` otherwise — `--no-github`, `gh`
  unavailable, no merged PR): `pr_to_first_review_hours_median` (PR opened → first review by someone else than
  its author), `review_to_merge_hours_median` (last review before the merge → merge), `prs`, `reviewed_prs`,
  `ci_queue_minutes_median` (GitHub Actions jobs: created → started, the 10 latest completed runs of the
  window), `ci_jobs`, `method`, `reason`.

## Success Criteria

- The quality gate's blocked event carries a signature of the failure and the files changed, and a green run after a block logs `quality.cleared`.
  verify: `node --test plugins/kaizen/tests/learn.test.mjs`
- `findingsOf` counts Critical, Required, Optional and Nit findings of agent-skills' review template, "None" not counted; the review hook records them and `evidence.review.findings` reports them.
  verify: `node --test plugins/kaizen/tests/learn.test.mjs`
- `kaizen learn suggest` proposes a candidate for a quality gate blocked twice on one signature, an escalation, a contract stop, a weakening stop, a review whose findings a later review cleared, and an inbox report, each with symptom, supposed cause, evidence, files and a valid `problem_type`.
  verify: `node --test plugins/kaizen/tests/learn.test.mjs`
- An inbox report written as a test scenario is skipped with its reason; a decided candidate is no longer suggested.
  verify: `node --test plugins/kaizen/tests/learn.test.mjs`
- `status` proposes `/kaizen:learn` when candidates are pending, after the cycle's command; `evidence.learnings.candidates` counts the branch's.
  verify: `node --test plugins/kaizen/tests/learn.test.mjs`
- The review gate refuses Claude's writes to the inbox.
  verify: `node --test plugins/kaizen/tests/learn.test.mjs`
- The reviewer harness scores recall and noise from parsed reviews, reads a judge's answer, compares two runs and reports regressions; every shipped case is well-formed and its diff applies to nothing it should not reveal (no test file in a bug case).
  verify: `node --test plugins/kaizen/tests/reviewer-eval.test.mjs`
- `kaizen evals reviewer build-from-repo` builds bug cases from fix and revert commits and from bug-track learnings, clean cases from healthy changes, and lists what it skipped.
  verify: `node --test plugins/kaizen/tests/reviewer-eval.test.mjs`
- `metrics` reports `cost_per_change` matching merged changes to ledger items, and `waits` from GitHub (`null` with the reason without it).
  verify: `node --test plugins/kaizen/tests/metrics.test.mjs`
- The freeze policy, the forge guide (GitHub Actions and GitLab CI jobs, evidence check, CODEOWNERS) and every user-facing change are documented; version 1.7.0.
  verify: `node --test plugins/kaizen/tests/contracts.test.mjs`
- `kaizen.evidence/1` keeps exactly its keys; the whole suite stays green on Linux, macOS and Windows, Node 18 and 22; no assertion removed.
  verify: `node --test plugins/kaizen/tests/*.test.mjs`

## Boundaries

- **Always**: test first; state paths only through `lib.mjs`; one review parser (`findingsOf`); English in
  the repository; candidates are suggestions — only `/kaizen:learn` writes a learning.
- **Ask first** (pre-approved here): the version 1.7.0.
- **Never**: edit `plugins/kaizen/agent-skills/`; add a reading capability to `shell.mjs`; write a learning
  from `learn suggest`; run the reviewer evaluation in CI; put a candidate or a finding count into
  `evidence.ready`; change `kaizen.evidence/1`'s keys or `kaizen.status/1`'s existing keys.

## Decisions (and trade-offs)

- **Candidates from recorded events, the hooks record a little more.** The friction log is append-only: it
  is the history `reviews.json` (last review per branch) is not. Trade-off: events logged before 1.7.0 have no
  signature (grouped by checks, `confidence: "low"`), no findings (no review candidate).
- **A review candidate needs the later, cleaner review.** The durability test asks for a problem solved and
  verified; a second review with fewer findings is the proof Kaizen holds. Trade-off: a finding fixed and
  never reviewed again is not suggested — the harvest still reads the branch's commits.
- **Quality candidates at two blocks with one signature, or one escalation.** One block is ordinary TDD
  red; twice on the same failure means the fix was not obvious. Trade-off: a signature from the first failing
  line can split one cause in two (another test fails first) — grouped by branch too, the human merges.
- **The inbox in the shared state, protected from Claude.** It survives worktrees, `KAIZEN_STATE_DIR` moves
  it, it is never committed, and the generator cannot fill it with its own reports. Trade-off: a factory
  needs the folder (`status --json` → `state.inbox`).
- **Scenario-like reports skipped, not rewritten.** Kaizen cannot tell a hidden scenario from a report; it
  refuses the obvious shape and says why. Trade-off: a user report that happens to say "Given … when … then"
  is skipped — restate it.
- **`learn decide` records outcomes; nothing auto-expires.** A candidate stays until a person or the skill
  decides. Trade-off: one command more in the skill; `--since` bounds the window anyway.
- **`status` appends `/kaizen:learn`, never first while the cycle has a step.** `next[0]` stays the cycle's
  command for orchestrators (`kaizen.status/1`); when the cycle is done, learning comes before the next spec.
- **The reviewer is run through `claude -p --agent kaizen:code-reviewer`** (checked in `claude --help`: "Agent
  for the current session"), the plugin loaded with `--plugin-dir`, read-only tools: the persona as it is
  shipped, with its model and effort unless `--model`/`--effort` pin them.
- **Deterministic scoring first, an optional judge.** File + terms matching is cheap, testable and
  reproducible; a model judge is closer to "did it find the bug" — `--judge` when the terms are drafts.
  Trade-off: a correct finding worded differently is missed by the terms.
- **Bug cases from the fix's non-test files only.** The fix's test would point at the bug. Trade-off: a fix
  whose only change is a test produces no case (listed as skipped).
- **Results outside the repository by default** (shared state): runs are measurements, cases are artefacts.
- **`cost_per_change` takes the item's whole ledger cost**, not the window's share: a change's cost does not
  depend on when the window starts. Trade-off: an item merged in several changes counts its whole cost for
  each (said in `method`).
- **`waits` from GitHub only; Kaizen's local review is not a "first review".** Kaizen reviews before the
  push, so before the PR exists. CI queue time from the jobs of the 10 latest runs: 11 API calls at most.
  The fields read (`reviews`, `headRefName`, `mergeCommit`, `author` of `gh pr list --json`; `created_at`,
  `started_at` of the Actions jobs) follow GitHub's documented fields; they could not be checked against the
  live API in this session (the `gh` calls were refused) — the code treats a missing field as no data.
- **Version 1.7.0**: new commands, new fields, no breaking change.
- **`contract open` not attempted**: refused to Claude in step 2 by the installed review gate, by design.
  The spec is a new file (free) and the plan appends Tasks 13+ to `tasks/todo.md` (adding criteria is free),
  all committed before the first code edit.

## Out of Scope (Deferred)

- A learning written by `learn suggest` itself: the durability test is the skill's (and a person's).
- Running the reviewer evaluation in CI, or on every release automatically: cost.
- Reading `HEAD:<spec>` for the tier in `evidence` (deferred by step 2).
- Deployment, incident and restore times: Kaizen does not deploy.
- A merge policy driven by `evidence` or the evaluation: the factory's.

## Known Limits

- A signature is a heuristic: two different failures sharing their first failing line share a signature;
  a flaky test shows as one cause blocked twice — the durability test drops it.
- The scenario detector catches the Gherkin shape only.
- The review parser reads agent-skills' template; a review in free prose has its findings uncounted
  (`findings: 0` while the verdict is still read).
- Keyword scoring misses a finding worded without the expected terms; drafts from `build-from-repo` score
  on the file only, which counts any Required finding on that file as found — curate the terms or use
  `--judge`.
- `cost_per_change` sees only the turns of this machine's ledger (the factory's runners each have theirs
  unless they share `KAIZEN_STATE_DIR`).
- `waits` excludes the author's own reviews but counts bots' reviews as reviews.
