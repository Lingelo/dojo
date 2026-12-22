# Spec Delta: Kaizen 1.6.0 — risk tiers and executable criteria

Status: active
Risk: routine

> Spec and plan gates approved in advance by Angelo (headless run, 2026-12-22: "vas-y pour tout"): no
> question asked; the decisions below are the author's, each with its trade-off. Step 2 of 3 of
> [SPEC-kaizen-factory.md](SPEC-kaizen-factory.md) (step 1: state, `kaizen evidence`, headless guide).

## Objective

The same ceremony guards a three-line fix and a payment flow; the frozen contract freezes criteria nobody
ran; a factory cannot tell how much human reading a change needs. Anthropic's "The path to an AI-native
SDLC" (December 2026) ties the level of human review to the risk: exploration → read the result; routine →
read the test results and the remarks; critical → read every step, from the spec to production. This change
gives Kaizen that dial, without leaving its scope (gates, memory, PR follow-up, measure):

1. **Risk tiers** — `Risk: exploration | routine | critical` in the spec; the gates read it.
2. **Executable criteria** — a success or acceptance criterion may carry `verify: <command>`;
   `kaizen criteria --run` runs them, `kaizen evidence` reports them.
3. **Metrics per tier** — throughput, rework, change failure rate and friction split by tier.

Users: whoever writes the spec (the tier is a decision of the spec, like its criteria), the factory that
reads `evidence`, and the person who decides how much to read.

## Current Behavior

- One push rule for every change: a review within `review.max_unreviewed_lines` (80) of HEAD.
- `kaizen evidence` reports `risk: null`, `criteria: []`, `criteria_with_verify: 0` (step 1 placeholders).
- Success criteria are prose: the frozen contract protects their wording, nothing runs them.
- `metrics` gives one set of numbers for every change.

## New Behavior

### 1. The tier

- **Where**: a `Risk:` line in the header of the spec in effect (before its first `## `, the rule of
  `Status:`; `Risk: critical`, `**Risk:** critical`, or `risk: critical` in a YAML frontmatter). The spec in
  effect is the one `evidence` already uses (agentskills.mjs `specInEffect`, now shared): the active delta
  spec the plan names (`Source spec:`), else the only active delta spec, else `SPEC.md` / `docs/SPEC.md`.
  A delta spec states its own tier (no inheritance from `SPEC.md`).
- **Default**: `risk.default` (`routine`) when the spec has no `Risk:` line, or when there is no spec.
- **Invalid value** (`Risk: high`): the gates apply `critical` (fail closed), `status` warns, `evidence`
  reports `risk: null` and is not ready (`missing` names the value).
- **Effects** (none loosens the safety gates: the secret scan, no-weakening, the frozen contract and the
  quality gate stay on at every tier):

| Tier | Push gate | `evidence.ready` | `status` |
|---|---|---|---|
| `exploration` | no review required while the branch's unreviewed lines stay within `review.max_unreviewed_lines × risk.exploration_factor` (80 × 5 = 400) | unchanged: a review covering HEAD | says the push needs no review under the ceiling |
| `routine` | unchanged | unchanged | unchanged |
| `critical` | a review covering HEAD exactly (0 lines), **and** Claude Code's prompt asks the person to confirm every push, reviewed or not (refused in bypass mode) | also every success criterion of the spec has a `verify` that passed on HEAD's content (and the spec has at least one) | recommends `/kaizen:doubt` on the plan and `/kaizen:security` until each has run on the branch |

- **Changing the tier while building is a contract change**: the spec's tier is part of its frozen
  contract (stopped once, then the person's prompt), raised or lowered. **Lowering it is also a weakening**:
  `risk_lowered` (commit gate, Stop hook, `kaizen weakening scan`), as is removing the line when the default
  is lower, or adding a lower one.
- **Hints, never a silent reclassification**: `risk.hints` (case-insensitive regular expressions on
  repository-relative paths: authentication, passwords and secrets, cryptography, payment, personal data).
  When the tier is not `critical` and a file the branch changes matches one, `status` warns (text and
  `risk.hints` in the JSON) and the post-edit hook reminds Claude once per session and file.
- **Recorded practices**: the review hook (`--evidence`) records, per branch (`practices.json`), the doubt
  skill (`doubt-driven-development`) and the security skill (`security-and-hardening`) or the
  `security-auditor` persona when they run. Protected like the other state files.
- Friction events carry the `risk` in effect when they were logged.
- Configuration (contract gate): lowering `risk.default`, raising `risk.exploration_factor` or removing a
  `risk.hints` entry is a loosening.

### 2. Executable criteria

- **Syntax**: a line indented by at least two spaces right under the criterion, not a list item:

  ```markdown
  - A refund restores the stock
    verify: `npm test -- refund.test.js`
  - [ ] The totals are exact to the cent
    verify: `node --test tests/totals.test.mjs`
  ```

  The command sits between single backticks (it cannot contain one). agent-skills reads it as the
  criterion's continuation, unchanged; Kaizen's reader takes it out of the criterion's text.
- **Frozen contract**: a criterion's identity is its text without the `verify:` line. While frozen, a
  `verify` removed or changed is a contract change; a `verify` added to a criterion is free (it raises the
  bar).
- **Ids**: `c` + the first 8 hex digits of the SHA-1 of the criterion's text (stable when criteria move);
  a duplicate gets `-2`, `-3`.
- **`kaizen criteria [--json] [--run]`**: the success criteria of the spec in effect (`source: "spec"`)
  and the acceptance criteria of `tasks/todo.md` (`source: "tasks"`, `task: <n>`), each with `id`, `text`,
  `verify`, `status`. `--run` runs every `verify` from the repository root, one after the other, each
  bounded by `gate.timeout_seconds` (`run-bounded.mjs`: the process tree is killed past it), and records
  the results with the tree they ran on in `criteria.json` (branch scope, protected). Exit 0 when nothing
  failed, 1 when a `verify` failed or timed out, 2 on a usage error. Without `--run`, statuses come from the
  last recorded run.
- **Status of a criterion**: `no_verify`; `not_run` (no recorded run, the `verify` changed since, or the
  run's content is not HEAD's); `pass`; `fail`.
- **`evidence`**: `criteria` = the spec's success criteria (not the tasks'), `spec.criteria_with_verify`
  = those with a `verify`. `evidence` stays read-only: it never runs a command.
- **Reminder when the plan is written**: when the post-edit hook sees the spec, `tasks/plan.md` or
  `tasks/todo.md` written, its context lists the criteria without `verify` (at `critical`: "required for
  evidence.ready"), once per version of the file — in the same message as the learnings, and even when no
  learning matches.

### 3. Metrics per tier

`metrics` gains `by_risk: { exploration, routine, critical, unknown, method }`, each with `changes`,
`deployment_frequency_per_week`, `rework_rate`, `change_failure_rate`, `friction_events` (`null` when there
is nothing to measure). A change's tier: the `Risk:` line of the spec files it touches (the highest when
several), else of `SPEC.md` / `docs/SPEC.md` at that commit; none declared → `unknown`. A friction event's
tier: its `risk` field; older events → `unknown`. The existing keys do not change.

## Success Criteria

- The tier comes from the spec in effect's `Risk:` line, `risk.default` otherwise; an invalid value is applied as critical by the gates, reported as `risk: null` and not ready by `evidence`, and warned about by `status`.
  verify: `node --test plugins/kaizen/tests/risk.test.mjs`
- At `exploration`, an unreviewed push within `max_unreviewed_lines × exploration_factor` lines goes out; beyond it, the push gate stops it as today.
  verify: `node --test plugins/kaizen/tests/risk.test.mjs`
- At `critical`, a reviewed push covering HEAD still reaches the person's prompt (refused in bypass mode), and one line after the review stops it.
  verify: `node --test plugins/kaizen/tests/risk.test.mjs`
- Changing a spec's tier while the contract is frozen is stopped once; lowering it is a `risk_lowered` weakening finding.
  verify: `node --test plugins/kaizen/tests/risk.test.mjs`
- `status` warns when a non-critical branch touches a hinted path, and recommends `/kaizen:doubt` and `/kaizen:security` at `critical` until the hook recorded them.
  verify: `node --test plugins/kaizen/tests/risk.test.mjs`
- `metrics` reports `by_risk` with throughput, rework, change failure rate and friction per tier, `unknown` when undeclared.
  verify: `node --test plugins/kaizen/tests/risk.test.mjs`
- A `verify:` line is read under success and acceptance criteria, kept out of the criterion's text; removing or changing it while frozen is stopped, adding it is free.
  verify: `node --test plugins/kaizen/tests/criteria.test.mjs`
- `kaizen criteria --run` runs each verify bounded, records the results with their tree, and exits 1 when one fails.
  verify: `node --test plugins/kaizen/tests/criteria.test.mjs`
- `evidence` fills `criteria` and `criteria_with_verify` from the recorded run, `not_run` when the content changed since; at `critical`, `ready` needs every criterion in `pass`.
  verify: `node --test plugins/kaizen/tests/criteria.test.mjs`
- Writing the spec or the plan adds a reminder of the criteria without `verify` to Claude's context, even when no learning matches.
  verify: `node --test plugins/kaizen/tests/criteria.test.mjs`
- `kaizen.evidence/1` keeps exactly its keys; `criteria.json` and `practices.json` are refused to Claude's writes like the other state files.
  verify: `node --test plugins/kaizen/tests/evidence.test.mjs plugins/kaizen/tests/review.test.mjs`
- Every user-facing change is documented (concepts, features, configuration, cli, state-and-files, troubleshooting, READMEs, positioning with a "Risk tiers" line, CHANGELOG, `CLAUDE.md`), version 1.6.0.
  verify: `node --test plugins/kaizen/tests/contracts.test.mjs`
- The whole suite stays green on Linux, macOS and Windows, Node 18 and 22; no assertion removed.
  verify: `node --test plugins/kaizen/tests/*.test.mjs`

## Boundaries

- **Always**: test first; the tier and the criteria read by one resolver (agentskills.mjs); state paths
  only through `lib.mjs`; English in the repository.
- **Ask first** (pre-approved here): the version 1.6.0 (step 1 is 1.5.0, unreleased: a minor bump on top).
- **Never**: edit `plugins/kaizen/agent-skills/`; add a reading capability to `shell.mjs` (two protected
  file names are list entries); loosen a safety gate by tier; run a criterion's command from a hook or from
  `evidence`; change `kaizen.evidence/1`'s keys.

## Decisions (and trade-offs)

- **The tier lives in the spec, not in the configuration.** It is a property of the change, decided with
  its criteria and frozen with them. `risk.default` only covers the undeclared. Trade-off: a repository whose
  every change is critical declares it per spec, or sets `risk.default: critical`.
- **No inheritance from `SPEC.md` to a delta spec.** One line to read, one place to change it. Trade-off: a
  delta spec of a critical product that forgets its line runs at `risk.default`; the hints warn.
- **Invalid tier → critical for the gates, `null` in `evidence`.** Fail closed without inventing a value.
- **Raising the tier while building is stopped too** (as the step's request says: changing the tier is
  changing the contract), unlike adding a criterion. Trade-off: one prompt for a tightening.
- **Exploration still needs a review for `evidence.ready`**: the contract shared with the factory says
  "the review covers head". An exploration branch can be pushed unreviewed; it is never "ready".
- **Critical asks the person on every push, even reviewed**: the article's "read every step". In a
  headless run nobody answers the prompt: the push is denied unless the factory routes Claude Code's
  permission prompt to a person (`--permission-prompt-tool`) or the person pushes the reviewed branch.
- **`verify:` as an indented line, not a sub-bullet nor a suffix**: a sub-bullet would be counted as a
  criterion (`criteria_total`), a suffix makes the criterion's text depend on its command. One syntax.
- **Ids from the text's hash**: stable when criteria move, readable enough in a JSON a machine reads.
- **`evidence.criteria` = the spec's criteria only**: `criteria_total` already counts those (step 1); the
  tasks' criteria are the plan's breakdown, listed and run by `kaizen criteria`.
- **Results recorded, never run by `evidence`**: `evidence` stays a cheap read of recorded facts; the
  run's tree is compared with HEAD as the review's is (any line changed → `not_run`).
- **`gate.timeout_seconds` bounds each verify**: no new key for one number.
- **Practices recorded by the existing PostToolUse hook** (Skill/Agent): what ran, never what Claude
  says it did.
- **`contract open` refused in this session**: tried once as the headless guide says, refused by the
  installed 1.4.1 review gate (Claude running it is refused by design). The spec is a new file (free) and
  the plan appends Tasks 6+ to `tasks/todo.md` (adding criteria is free); step 1's tasks stay as they are.

## Out of Scope (Deferred)

- Reviewer evaluation set, `learnings.candidates`, cost per delivered feature and waiting times — step 3.
- Counting review findings (`review.findings`) — needs the hook to parse the review's sections.
- A `verify` syntax for commands holding a backtick.
- Running the criteria from the quality gate: the checks of `verify` already run there; criteria are run
  on purpose, before the PR.
- Tier per change from the PR's labels or a tracker: Kaizen reads the repository only.

## Known Limits

- `verify: \`true\`` passes: the frozen contract keeps the command from changing silently, the review must
  judge whether it checks anything.
- `kaizen criteria --run` runs commands written in the repository — the same trust as `verify` in the
  configuration or a test suite: run it on code you would test.
- Hints are path patterns: a payment module named `ledger/` is not hinted, `author.js` is not matched by
  `auth` on purpose; the spec's author decides, the hint only warns.
- A change's tier in `metrics` is read from the specs at that commit: a squash merge that dropped its
  delta spec counts as `SPEC.md`'s tier.
- The tier is read from the working tree, not from HEAD (`riskOf`): an uncommitted lowering of the
  `Risk:` line changes the push gate's and `evidence`'s tier. While building, the frozen contract stops
  that edit and the end-of-turn weakening check reports it; outside a session (an orchestrator's own
  edit) nothing does. Reading `HEAD:<spec>` in `evidence` is deferred (review of 1.6.0).
- At `exploration`, a review can make the push stricter than none: with no review, 300 lines go out;
  with a review whose verdict is blocked and nothing changed since, the push is stopped. Kept on purpose —
  a Critical finding is not ignored because the tier is low.
- Switching the spec in effect (a new lower delta spec, a `Status:` flipped) is a `risk_lowered` at the
  commit and at the end of the turn, not a contract stop at the edit: the contract reads one file.
- The default hints are not anchored: `secret` matches `scripts/secrets.mjs`, `crypto` any path with the
  word. Only a warning; narrow `risk.hints` in the project's configuration.
