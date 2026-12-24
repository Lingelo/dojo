# Tasks: Kaizen 1.5.0 — driven by a software factory

## Task 1: state resolver and every caller

**Description:** `lib.mjs` resolves the shared, branch and worktree folders (git common dir, git dir,
`state.dir`, `KAIZEN_STATE_DIR`), migrates Kaizen ≤ 1.4 state, writes atomically; `ledger.mjs`,
`quality-gate.mjs`, `doctor.mjs`, `kaizen.mjs` (gate, pr), `metrics.mjs` go through it.

**Acceptance criteria:**
- [x] Friction and ledger written in a linked worktree are read from the main clone after the worktree is removed
- [x] A review recorded in one worktree is seen by another worktree on the same branch; a contract opened in one is not open in another
- [x] Old `.kaizen/state/` moved on first use, nothing lost, folder removed
- [x] `state.dir` and `KAIZEN_STATE_DIR` move the shared and branch scopes

**Verification:**
- [x] Tests pass: `node --test plugins/kaizen/tests/state.test.mjs`
- [x] Full suite: `node --test plugins/kaizen/tests/*.test.mjs`

**Dependencies:** None

**Files likely touched:**
- `plugins/kaizen/scripts/lib.mjs`
- `plugins/kaizen/scripts/ledger.mjs`, `quality-gate.mjs`, `doctor.mjs`, `kaizen.mjs`
- `plugins/kaizen/tests/state.test.mjs`, `plugins/kaizen/tests/helpers.mjs`

**Estimated scope:** M

## Task 2: protection of the new folders

**Description:** The review gate refuses writes to the gate state in its new folders; the contract gate
treats a change of `state.dir` as a loosening.

**Acceptance criteria:**
- [x] Write and Bash redirection to the branch folder's `reviews.json` refused, as under `.kaizen/state/`
- [x] A custom `state.dir` is protected too
- [x] `state.dir` changed by Claude is stopped once (loosening)

**Verification:**
- [x] Tests pass: `node --test plugins/kaizen/tests/review.test.mjs plugins/kaizen/tests/contract.test.mjs`

**Dependencies:** Task 1

**Files likely touched:**
- `plugins/kaizen/scripts/review-gate.mjs`
- `plugins/kaizen/scripts/contract.mjs`

**Estimated scope:** S

## Task 3: recorded facts

**Description:** The review hook records the model it saw; the quality gate records its last result per
branch (`quality.json`); friction events carry their branch.

**Acceptance criteria:**
- [x] Persona review with a `model` parameter records it; skill review records the transcript's model; otherwise null
- [x] Green, blocked and released gates leave `quality.json` with `last` and `blocks`
- [x] Every friction event logged on a branch carries `branch`

**Verification:**
- [x] Tests pass: `node --test plugins/kaizen/tests/review.test.mjs plugins/kaizen/tests/gate.test.mjs plugins/kaizen/tests/friction.test.mjs`

**Dependencies:** Task 1

**Files likely touched:**
- `plugins/kaizen/scripts/review-state.mjs`, `review-hooks.mjs`, `quality-gate.mjs`, `lib.mjs`

**Estimated scope:** S

## Task 4: `kaizen evidence` and `status --json`

**Description:** `scripts/evidence.mjs` assembles `kaizen.evidence/1`; the CLI prints JSON or text and
exits 0/3/2; `status --json` gains `schema` and `state`.

**Acceptance criteria:**
- [x] Exact key set of `kaizen.evidence/1` pinned by a test
- [x] Exit 0 on a branch reviewed at HEAD; 3 with a commit after the review, without a review, or with a blocked verdict; `missing` says why
- [x] Unknown fields are null; cost, friction, weakening and cited learnings come from recorded facts
- [x] `status --json` has `schema: "kaizen.status/1"`, `state`, `next[].command`/`why`

**Verification:**
- [x] Tests pass: `node --test plugins/kaizen/tests/evidence.test.mjs plugins/kaizen/tests/cli.test.mjs plugins/kaizen/tests/contracts.test.mjs`

**Dependencies:** Tasks 1, 3

**Files likely touched:**
- `plugins/kaizen/scripts/evidence.mjs`, `plugins/kaizen/scripts/kaizen.mjs`
- `plugins/kaizen/tests/evidence.test.mjs`

**Estimated scope:** M

## Task 5: documentation and release

**Description:** The headless guide with a minimal orchestration script, factory.md, every reference
page, READMEs, positioning, CHANGELOG, version 1.5.0, the repository's CLAUDE.md, the site if a number
changes.

**Acceptance criteria:**
- [x] `docs/guides/headless.md` with a runnable minimal orchestrator; factory.md: no push nor code by the orchestrator, PR refused without a ready evidence
- [x] features, cli, configuration, state-and-files, troubleshooting, README, positioning, CHANGELOG, CLAUDE.md updated

**Verification:**
- [x] Tests pass: `node --test plugins/kaizen/tests/*.test.mjs`

**Dependencies:** Tasks 1–4

**Files likely touched:**
- `plugins/kaizen/docs/**`, `plugins/kaizen/README.md`, `plugins/kaizen/CHANGELOG.md`
- `plugins/kaizen/.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `CLAUDE.md`, `README.md`

**Estimated scope:** M

<!-- Step 2 (1.6.0): SPEC-risk-and-criteria.md -->

## Task 6: the tier — resolver, configuration, friction, evidence

**Description:** `agentskills.mjs` gains `specInEffect`, `readRisk`, `riskOf`; `lib.mjs` the `risk`
configuration (`default`, `exploration_factor`, `hints`) and the tier on every friction event; `evidence`
reports the tier (null and not ready when invalid).

**Acceptance criteria:**
- [x] `Risk:` read from the header or the frontmatter of the spec in effect; `risk.default` otherwise; an invalid value is critical for the gates and null in evidence
  verify: `node --test plugins/kaizen/tests/risk.test.mjs`
- [x] Each friction event carries the tier in effect
  verify: `node --test plugins/kaizen/tests/risk.test.mjs`

**Verification:**
- [x] Tests pass: `node --test plugins/kaizen/tests/risk.test.mjs plugins/kaizen/tests/evidence.test.mjs`

**Dependencies:** None

**Files likely touched:**
- `plugins/kaizen/scripts/agentskills.mjs`, `lib.mjs`, `evidence.mjs`
- `plugins/kaizen/tests/risk.test.mjs`, `plugins/kaizen/tests/evidence.test.mjs`

**Estimated scope:** S

## Task 7: push gate by tier, practices, state protection

**Description:** `decidePush` sets the ceiling from the tier (exploration × factor, critical 0) and asks
for confirmation at critical; `review-gate.mjs` turns it into Claude Code's prompt; `review-hooks.mjs`
records the doubt and security practices; `criteria.json` and `practices.json` are branch state, protected.

**Acceptance criteria:**
- [x] Exploration: an unreviewed push within the ceiling goes out; beyond it, stopped
  verify: `node --test plugins/kaizen/tests/risk.test.mjs`
- [x] Critical: a reviewed push still asks the person (refused in bypass mode); a line after the review stops it
  verify: `node --test plugins/kaizen/tests/risk.test.mjs`
- [x] Doubt and security recorded per branch; Claude's writes to `criteria.json` and `practices.json` refused
  verify: `node --test plugins/kaizen/tests/risk.test.mjs`

**Verification:**
- [x] Tests pass: `node --test plugins/kaizen/tests/risk.test.mjs plugins/kaizen/tests/review.test.mjs`

**Dependencies:** Task 6

**Files likely touched:**
- `plugins/kaizen/scripts/review-state.mjs`, `review-gate.mjs`, `review-hooks.mjs`, `lib.mjs`

**Estimated scope:** M

## Task 8: the tier in the frozen contract and in no-weakening

**Description:** a spec's tier is part of its contract (any change while frozen is stopped);
`risk_lowered` in `weakening.mjs`; `configLoosening` flags the `risk` keys.

**Acceptance criteria:**
- [x] A tier changed while frozen is stopped once; stating the default tier is free
  verify: `node --test plugins/kaizen/tests/risk.test.mjs`
- [x] Lowering, removing (default lower) or adding a lower tier is a `risk_lowered` finding
  verify: `node --test plugins/kaizen/tests/risk.test.mjs`
- [x] Lowering `risk.default`, raising `risk.exploration_factor`, removing a hint are loosenings
  verify: `node --test plugins/kaizen/tests/risk.test.mjs`

**Verification:**
- [x] Tests pass: `node --test plugins/kaizen/tests/risk.test.mjs plugins/kaizen/tests/contract.test.mjs plugins/kaizen/tests/weakening.test.mjs`

**Dependencies:** Task 6

**Files likely touched:**
- `plugins/kaizen/scripts/contract.mjs`, `weakening.mjs`

**Estimated scope:** S

## Task 9: executable criteria

**Description:** the contract reader takes the `verify:` line out of the criterion; `criteria.mjs` gives
ids and statuses and runs them; `kaizen criteria [--json] [--run]`; `evidence` fills `criteria`.

**Acceptance criteria:**
- [x] `verify:` read under success and acceptance criteria; removed or changed while frozen is stopped, added is free
  verify: `node --test plugins/kaizen/tests/criteria.test.mjs`
- [x] `criteria --run` runs bounded, records with the tree, exit 1 on a failure, 2 on a usage error
  verify: `node --test plugins/kaizen/tests/criteria.test.mjs`
- [x] `evidence.criteria` from the recorded run, `not_run` after a change; critical ready needs every criterion in pass
  verify: `node --test plugins/kaizen/tests/criteria.test.mjs`

**Verification:**
- [x] Tests pass: `node --test plugins/kaizen/tests/criteria.test.mjs plugins/kaizen/tests/evidence.test.mjs plugins/kaizen/tests/contract.test.mjs`

**Dependencies:** Task 6

**Files likely touched:**
- `plugins/kaizen/scripts/contract.mjs`, `criteria.mjs` (new), `kaizen.mjs`, `evidence.mjs`
- `plugins/kaizen/tests/criteria.test.mjs`

**Estimated scope:** M

## Task 10: status and the post-edit reminders

**Description:** `status` reports the tier, the hinted files and the missing practices (next commands at
critical); the post-edit hook lists the criteria without `verify` when the spec or the plan is written, and
warns once per session and file when a hinted file is edited below critical.

**Acceptance criteria:**
- [x] `status --json` has `risk` (tier, declared, spec, invalid, hints, practices); at critical `/kaizen:doubt` and `/kaizen:security` come first until recorded
  verify: `node --test plugins/kaizen/tests/risk.test.mjs`
- [x] Writing the spec or the plan adds the reminder even when no learning matches
  verify: `node --test plugins/kaizen/tests/criteria.test.mjs`

**Verification:**
- [x] Tests pass: `node --test plugins/kaizen/tests/risk.test.mjs plugins/kaizen/tests/criteria.test.mjs plugins/kaizen/tests/learnings.test.mjs`

**Dependencies:** Tasks 7, 9

**Files likely touched:**
- `plugins/kaizen/scripts/kaizen.mjs`, `post-edit.mjs`

**Estimated scope:** S

## Task 11: metrics per tier

**Description:** `metrics.by_risk`: changes, frequency, rework, change failure rate, friction per tier,
`unknown` when undeclared; the tier of each change read in one `git cat-file --batch`.

**Acceptance criteria:**
- [x] `by_risk` splits the numbers per tier; existing keys unchanged
  verify: `node --test plugins/kaizen/tests/risk.test.mjs`

**Verification:**
- [x] Tests pass: `node --test plugins/kaizen/tests/risk.test.mjs plugins/kaizen/tests/cli.test.mjs`

**Dependencies:** Task 6

**Files likely touched:**
- `plugins/kaizen/scripts/metrics.mjs`

**Estimated scope:** S

## Task 12: documentation and release

**Description:** concepts (gates, the loop, factory), features, configuration, cli, state-and-files,
troubleshooting, headless guide, READMEs, positioning ("Risk tiers"), CHANGELOG, 1.6.0, `CLAUDE.md`, the
site if a number changes.

**Acceptance criteria:**
- [x] Every new key, command, state file and behaviour documented; the article cited as the source of the tiers
  verify: `node --test plugins/kaizen/tests/contracts.test.mjs`
- [x] Version 1.6.0 in the manifest, the marketplace and the CHANGELOG
  verify: `node --test plugins/kaizen/tests/contracts.test.mjs`

**Verification:**
- [x] Tests pass: `node --test plugins/kaizen/tests/*.test.mjs`

**Dependencies:** Tasks 6–11

**Files likely touched:**
- `plugins/kaizen/docs/**`, `plugins/kaizen/README.md`, `plugins/kaizen/CHANGELOG.md`
- `plugins/kaizen/.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `CLAUDE.md`, `README.md`

**Estimated scope:** M

## Task 13: what the hooks record for the learning loop

**Description:** the quality gate's blocked event carries a failure signature, its first failing line and
the branch's files; a green run after a block logs `quality.cleared`; `findingsOf` (review-state.mjs) counts
a review's findings, the review hook records them with the reviewed head in `review_recorded`, `evidence`
reports `review.findings`; the weakening gate's events carry the files.

**Acceptance criteria:**
- [x] Blocked twice on one failure: one signature; on another failure: another; green after a block: `cleared`
  verify: `node --test plugins/kaizen/tests/learn.test.mjs`
- [x] `findingsOf` reads agent-skills' template, "None" not counted; `evidence.review.findings` filled
  verify: `node --test plugins/kaizen/tests/learn.test.mjs`

**Verification:**
- [x] Tests pass: `node --test plugins/kaizen/tests/learn.test.mjs plugins/kaizen/tests/review.test.mjs plugins/kaizen/tests/gate.test.mjs`

**Dependencies:** None

**Files likely touched:**
- `plugins/kaizen/scripts/quality-gate.mjs`, `review-state.mjs`, the review hook, `weakening-gate.mjs`, `evidence.mjs`
- `plugins/kaizen/tests/learn.test.mjs`

**Estimated scope:** M

## Task 14: `learn suggest`, `learn decide`, the inbox

**Description:** `learn.mjs` builds the candidates (quality, escalation, contract, weakening, review,
inbox), skips scenario-like reports, records decisions in `learn-candidates.json`; the CLI `learn suggest
[--json] [--since]` and `learn decide`; the review gate refuses Claude's writes to the inbox; `status`
appends `/kaizen:learn` and gives `state.inbox`; `evidence.learnings.candidates`; the `learn` skill's harvest
and `mode:auto` read the list.

**Acceptance criteria:**
- [x] Each source yields its candidate with symptom, supposed cause, evidence, files, a valid `problem_type`
  verify: `node --test plugins/kaizen/tests/learn.test.mjs`
- [x] A scenario-like report is skipped with its reason; a decided candidate is gone; unknown id → exit 2
  verify: `node --test plugins/kaizen/tests/learn.test.mjs`
- [x] `status` proposes `/kaizen:learn` after the cycle's command; `evidence` counts the branch's candidates
  verify: `node --test plugins/kaizen/tests/learn.test.mjs`
- [x] A Write to the inbox is refused by the review gate
  verify: `node --test plugins/kaizen/tests/learn.test.mjs`

**Verification:**
- [x] Tests pass: `node --test plugins/kaizen/tests/learn.test.mjs plugins/kaizen/tests/evidence.test.mjs plugins/kaizen/tests/cli.test.mjs`

**Dependencies:** Task 13

**Files likely touched:**
- `plugins/kaizen/scripts/learn.mjs`, `kaizen.mjs`, `lib.mjs`, `review-gate.mjs`, `evidence.mjs`
- `plugins/kaizen/skills/learn/SKILL.md`

**Estimated scope:** L

## Task 15: the reviewer harness and the dojo cases

**Description:** `evals/reviewer/harness.mjs`: load and validate cases, score a parsed review (files, terms,
severity), parse a judge's answer, summarise (recall, noise, false positive rate, cost), compare two runs,
run the persona through `claude -p --agent kaizen:code-reviewer`; `kaizen evals reviewer run|compare`;
shipped cases from dojo's `fix` commits and healthy changes.

**Acceptance criteria:**
- [x] Scoring, judge parsing, summary and compare are right on fixed review texts
  verify: `node --test plugins/kaizen/tests/reviewer-eval.test.mjs`
- [x] Every shipped case is valid, no bug case's diff touches a test file
  verify: `node --test plugins/kaizen/tests/reviewer-eval.test.mjs`

**Verification:**
- [x] Tests pass: `node --test plugins/kaizen/tests/reviewer-eval.test.mjs plugins/kaizen/tests/evals.test.mjs`

**Dependencies:** Task 13 (`findingsOf`)

**Files likely touched:**
- `plugins/kaizen/evals/reviewer/**`, `plugins/kaizen/evals/run.mjs`, `plugins/kaizen/scripts/kaizen.mjs`

**Estimated scope:** M

## Task 16: cases built from a project's history

**Description:** `kaizen evals reviewer build-from-repo`: bug cases from fix/revert commits (reverse of the
non-test files) and from bug-track learnings, clean cases from changes not followed by a fix, drafts, the
skipped list, never an overwrite.

**Acceptance criteria:**
- [x] A temp repo with a fix, a revert, a bug learning and a healthy change gives the expected cases and skips
  verify: `node --test plugins/kaizen/tests/reviewer-eval.test.mjs`

**Verification:**
- [x] Tests pass: `node --test plugins/kaizen/tests/reviewer-eval.test.mjs`

**Dependencies:** Task 15

**Files likely touched:**
- `plugins/kaizen/evals/reviewer/harness.mjs`

**Estimated scope:** M

## Task 17: cost per change and waiting times

**Description:** `metrics.cost_per_change` (ledger items ↔ merged changes: Jira key, merge subject, the
GitHub PR's head branch) and `metrics.waits` (first review, review → merge, CI queue; `null` with the reason
without GitHub); the fake `gh` answers `pr list` and the Actions API.

**Acceptance criteria:**
- [x] Merged changes matched to their item's cost, method and unmatched share reported
  verify: `node --test plugins/kaizen/tests/metrics.test.mjs`
- [x] Waits from a fake GitHub; `--no-github` → `null` with the reason
  verify: `node --test plugins/kaizen/tests/metrics.test.mjs`

**Verification:**
- [x] Tests pass: `node --test plugins/kaizen/tests/metrics.test.mjs plugins/kaizen/tests/cli.test.mjs`

**Dependencies:** None

**Files likely touched:**
- `plugins/kaizen/scripts/metrics.mjs`, `plugins/kaizen/tests/fixtures/fake-gh.mjs`

**Estimated scope:** M

## Task 18: freeze policy, forge guide, documentation, 1.7.0

**Description:** the freeze policy atop the limits of `gates.md` and in `CLAUDE.md`; `docs/guides/forge.md`
(branch protection, required review, weakening scan jobs for GitHub Actions and GitLab CI, the evidence
check and where it works, CODEOWNERS for critical); concepts, features, configuration, cli,
state-and-files, troubleshooting, headless guide, learn guide, metrics guide, READMEs, positioning,
CHANGELOG, 1.7.0, the site if a number changes.

**Acceptance criteria:**
- [x] Every new command, field, state file and behaviour documented; forge guide indexed
  verify: `node --test plugins/kaizen/tests/contracts.test.mjs`
- [x] Version 1.7.0 in the manifest, the marketplace and the CHANGELOG
  verify: `node --test plugins/kaizen/tests/contracts.test.mjs`

**Verification:**
- [x] Tests pass: `node --test plugins/kaizen/tests/*.test.mjs`

**Dependencies:** Tasks 13–17

**Files likely touched:**
- `plugins/kaizen/docs/**`, `plugins/kaizen/README.md`, `plugins/kaizen/CHANGELOG.md`, `README.md`
- `plugins/kaizen/.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `CLAUDE.md`

**Estimated scope:** M

<!-- 1.7.1: SPEC-review-verdict.md -->

## Task 19: the review reader

**Description:** `verdictOf` and `findingsOf` read French and English alike: verdict clause by clause with
negation, French sections, bold numbered items, a paragraph under a required heading; `unread` when nothing is
recognised.

**Acceptance criteria:**
- [x] The phrasings observed on 22–24/12 are read as asking for changes, with their finding
  verify: `node --test plugins/kaizen/tests/review-reader.test.mjs`
- [x] Approving reviews in English and French stay ready; a negated mention is no finding
  verify: `node --test plugins/kaizen/tests/review-reader.test.mjs`

**Verification:**
- [x] Tests pass: `node --test plugins/kaizen/tests/*.test.mjs`

**Dependencies:** None

**Files likely touched:**
- `plugins/kaizen/scripts/review-state.mjs`, `plugins/kaizen/tests/review-reader.test.mjs`

**Estimated scope:** M

## Task 20: the message that ends the review

**Description:** `review-turns.mjs` reads what the review launched and what still runs; the Stop hook records
only when it is over, on the tree frozen at the first held Stop; the background persona is read from its
notification, on the tree it was launched on.

**Acceptance criteria:**
- [x] One or several background agents, a shell, an agent that never returns, a closed session, a queued notification
  verify: `node --test plugins/kaizen/tests/review-turns.test.mjs`
- [x] A background persona: nothing at launch, its review at its notification
  verify: `node --test plugins/kaizen/tests/review-turns.test.mjs`

**Verification:**
- [x] Tests pass: `node --test plugins/kaizen/tests/review-turns.test.mjs plugins/kaizen/tests/review.test.mjs`

**Dependencies:** Task 19

**Files likely touched:**
- `plugins/kaizen/scripts/review-turns.mjs`, `review-hooks.mjs`, `review-state.mjs`, `review-gate.mjs`

**Estimated scope:** M

## Task 21: what the record means

**Description:** the push gate stops on `unread`; `evidence` holds on `unread`, `concerns` and Required findings;
`status` stops proposing `/kaizen:ship` for them.

**Acceptance criteria:**
- [x] `evidence` not ready with one clear line per cause, same keys and exit codes
  verify: `node --test plugins/kaizen/tests/evidence.test.mjs`
- [x] The push gate says what to do on `unread`
  verify: `node --test plugins/kaizen/tests/review-turns.test.mjs`

**Verification:**
- [ ] Tests pass: `node --test plugins/kaizen/tests/*.test.mjs`

**Dependencies:** Tasks 19, 20

**Files likely touched:**
- `plugins/kaizen/scripts/evidence.mjs`, `review-state.mjs`, `kaizen.mjs`, `metrics.mjs`

**Estimated scope:** S

## Task 22: documentation and release 1.7.1

**Description:** gates, features, configuration, cli, state-and-files, troubleshooting, headless and forge guides,
diagrams, README, positioning if it changes, CHANGELOG with the warning on older records, version, CLAUDE.md.

**Acceptance criteria:**
- [ ] Every behaviour documented; version 1.7.1 in the manifest and the CHANGELOG
  verify: `node --test plugins/kaizen/tests/contracts.test.mjs plugins/kaizen/tests/diagrams.test.mjs`

**Verification:**
- [ ] Tests pass: `node --test plugins/kaizen/tests/*.test.mjs`

**Dependencies:** Tasks 19–21

**Files likely touched:**
- `plugins/kaizen/docs/**`, `plugins/kaizen/README.md`, `plugins/kaizen/CHANGELOG.md`, `CLAUDE.md`

**Estimated scope:** S
