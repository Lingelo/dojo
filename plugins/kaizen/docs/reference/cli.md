# CLI reference (`scripts/kaizen.mjs`)

Every deterministic operation of Kaizen goes through one zero-dependency Node script (Node ≥ 18). The
skills and hooks call it; you can call it too:

```bash
K=plugins/kaizen/scripts/kaizen.mjs        # or the installed plugin's path
node $K                                    # one-line summary of every command
```

Conventions:

- It must run inside a git repository; otherwise it stops with `kaizen: no git repository here`.
- Flags are `--name value` or boolean `--name`. Paths are printed POSIX-style on every OS.
- Output: human-readable text, or JSON for commands that return data (most accept `--json`).
- **Exit codes**: `0` success · `1` a check is red (verify, secrets scan, weakening scan, learnings validate,
  review check, doctor `--strict`) · `2` usage error or exception (message on
  stderr, `kaizen: …`) · `3` `evidence`: the branch is not ready.

## Orientation

### `status [--json]`

Where the repository stands and what to run next — the backend of [`/kaizen:setup`](../guides/setup.md).
Reports branch, commits ahead of the base, uncommitted files, initialization, agent-skills' files
(`SPEC.md`, `tasks/plan.md`, tasks done and left in `tasks/todo.md`, `CONSTRAINTS.md`), number of
learnings, gate state, review state and push decision, and the ordered `next` list
([decision order](../concepts/the-loop.md#knowing-where-you-are)). With
[`models.enabled`](configuration.md#models), an item gains `launch` — the session to open for it,
`{ phase, model, effort, command }`, printed as `in a fresh session: claude --model sonnet --effort
medium` — and, for `/kaizen:build` with `models.build_fork`, `fork: "/kaizen:build-fork"`.

`--json` is a **contract for orchestrators** (`"schema": "kaizen.status/1"`): `next[0].command` is the
command to run next (`/kaizen:spec <what to build>`, `/kaizen:plan`, `/kaizen:build`, `/kaizen:review`,
`/kaizen:ship`, `/kaizen:watch`, `make the checks green`, `/kaizen:setup`) and `next[].why` the reason in a
sentence; `state: { shared, branch, worktree }` the [state folders](state-and-files.md#where-the-state-lives)
in use. Other keys: `repo`, `branch`, `default_branch`, `ahead_of_base`, `uncommitted_files`,
`initialized`, `agent_skills`, `learnings`, `gate`, `review`, and (1.6.0) `risk`: `{ tier, declared,
invalid, spec, unreviewed_ceiling, hints, practices }` — the [risk tier](../concepts/gates.md#risk-tiers)
in effect, the `Risk:` value as written when it is no tier, the spec it comes from, the lines a push may
carry without a new review (400 at `exploration` by default, 0 at `critical`), the changed files
`risk.hints` point at while the tier is below critical, and when the doubt and security practices were
seen run on the branch (`null`: not yet). At `critical`, once a plan exists, `next` starts with
`/kaizen:doubt` and `/kaizen:security` until each has run. Keys may be added within `kaizen.status/1`;
none is removed or renamed without a new schema.

### `doctor [--in-skill] [--json] [--strict]`

Are the guard rails on? One line per check with the command that fixes it:
[Doctor](../concepts/gates.md#doctor). `--in-skill` (passed by `/kaizen:setup`) reports missing hooks as
"off" rather than "not verified". Exit 0, or 1 with `--strict` when anything needs attention.

### `root`

The deliverable paths as JSON: `repo`, `docs_root`, `learnings`, `config_file`.

### `config`

The effective configuration (defaults, then `.kaizen/config.json`, then `.kaizen/config.local.json`) as
JSON. Every key: [Configuration](configuration.md).

### `init [--docs-root d] [--language l]`

Creates `.kaizen/config.json` and `<docs>/learnings/`, and adds `.kaizen/config.local.json` to
`.gitignore` (the state lives under git, never versioned:
[where the state lives](state-and-files.md#where-the-state-lives)). Leaves an existing configuration as is.

### `detect`

Stack and verification commands, as JSON: `test`, `lint`, `typecheck` (and `audit`), read from
`package.json` scripts, `Makefile`, `pyproject.toml`, `Cargo.toml`, `go.mod`, Gradle, Maven and others.
`verify` in the configuration takes precedence.

## Setup

### `install settings`

Declares the dojo marketplace and `kaizen@dojo` (agent-skills included) in the versioned
`.claude/settings.json`, keeping everything else.

## Checks

### `verify [--only test,lint,…|audit] [--json]`

Runs the verification commands sequentially, each bounded by `gate.timeout_seconds` (its whole process
tree killed on timeout). The dependency audit runs only with `--only audit`. Prints `✔/✘ name command
(seconds)` and the last 40 lines of each failure; `--json` returns
`[{ name, command, ok, exit, seconds, output }]`. Exit 1 if any is red.

### `gate status` · `gate off`

The [quality gate](../concepts/gates.md#the-quality-gate) of this repository. It turns itself **on** when
a session edits code and **off** when the checks are green; `status` prints its state (`{ active: false }`
when off); `off` lifts it by hand — when the failure is outside the task, said to the user.

### `secrets scan [--staged | --base <ref>] [--json]`

Looks for ~30 kinds of keys and tokens (cloud, git platforms, registries, AI providers, payments,
messaging, private keys, JWTs, database URLs with a password, generic `api_key = "…"` assignments) in
**added lines only**. Default scope: everything not committed yet (index, tracked changes, untracked
files); `--staged`: the index only; `--base <ref>`: the branch's commits since its merge base with
`<ref>` (for CI, e.g. `--base origin/main`). Placeholders (`example`, `changeme`, `${VAR}`…), lockfiles,
minified and vendored files and the `secrets.ignore` globs are skipped. Prints `file:line — type` with a
redacted preview, never the value. Exit 1 if anything is found. The same scan runs in the
[secret gate](../concepts/gates.md#no-secret-committed).

### `weakening scan [--staged | --base <ref>] [--json]`

Looks for the moves that make a check pass by lowering it — tests deleted or disabled, tests or
assertions removed (net, per file), coverage thresholds lowered, CI jobs made non-blocking or removed,
`|| true` on a check ([No weakening](../concepts/gates.md#no-weakening)). Default scope: everything not
committed yet; `--staged`: the index only; `--base <ref>`: the branch's commits since its merge base
(for CI: `--base origin/main`). Honours `weakening.tests`, `weakening.ci` and `weakening.ignore`. Prints
`file:line — kind: detail` (`(before)`: a line of the old version). Exit 1 on any finding.

### `criteria [--json] [--run]`

The [executable criteria](../concepts/gates.md#executable-criteria): the success criteria of the spec in
effect (`source: "spec"`) and the acceptance criteria of `tasks/todo.md` (`source: "tasks"`, `task: <n>`),
each with `id` (`c…` for the spec's, `t…` for the tasks', 8 hex digits of the text's SHA-1), `text`,
`verify` (`null` when the criterion has none) and `status`: `no_verify`, `not_run` (no recorded run, the
`verify` changed since, or the run's content is not HEAD's), `pass`, `fail`. `--run` runs every `verify`
from the repository root, one after the other, each within `gate.timeout_seconds` (its process tree killed
beyond: `exit: "timeout"`), prints the last lines of each failure, and records the results with the tree
they ran on (`criteria.json`, the branch's state) — what `evidence` reads. A run on uncommitted work counts
for `evidence` once that work is committed as it was — all of it: the comparison with HEAD is exact, so a
file left untracked at the run (it may be what made a command pass) makes every result `not_run`.

`--json`: `{ "schema": "kaizen.criteria/1", spec, tasks, risk, criteria: [...], run: { at, head } | null }`
(with `--run`, each criterion also has `exit` and `seconds`, and `output` when it failed). Exit **1** when
a `verify` failed with `--run`, **0** otherwise, **2** on an unknown option. The commands are the
repository's own: run them on code you would test.

### `contract status` · `contract open` · `contract close`

`status`: the [frozen contract](../concepts/gates.md#the-frozen-contract) — the files that carry one
and how many criteria (`files`), whether it is open for the repository (`repository`) or for sessions
(`sessions_open`). `open`: opens it for every session of this checkout (another worktree is not
concerned) until a session edits code or `close` — for a headless run or a factory, **from your terminal
or the orchestrator**: Claude running it is refused. `close`: freezes it again.

## Review

### `review status` · `review check`

`status`: the recorded review (tree, verdict, source — `code-review-and-quality` or `code-reviewer`)
and the push decision. `check`: the push decision alone, exit 1 when a push would be
stopped. The review records itself: there is no command to record one by hand.
[The review before push](../concepts/gates.md#the-review-before-push).

## Learnings

### `learnings search <words…> [--limit 8] [--json]`

Learnings ranked against the words: title and tags weigh 4, module and component 3, symptoms and root
cause 2, body 1 ([Learnings](../concepts/learnings.md#how-they-come-back)).

### `learnings validate [files…]` · `learnings list [--retire]` · `learnings stats`

`validate`: every learning (or the given files) against the schema, exit 1 if one is invalid. `list`:
JSON of path, title, type, module, date, `files` and `retire_when` when declared; `--retire` keeps only
those with `retire_when` (what `/kaizen:learn prune` checks). `stats`: counts by `problem_type`,
`component`, `module` — the corpus vocabulary to reuse.

## Metrics and cost

### `metrics [--since 90d] [--no-github]`

JSON with `window`, `changes`, `throughput`, `instability`, `by_risk` (1.6.0: the same numbers per
[risk tier](../concepts/metrics.md#per-risk-tier-by_risk)), `batch_size`, `kaizen_loop`, `friction`,
`work_items`. Every computation: [Metrics](../concepts/metrics.md).

### `cost [<item> | current] [--since 90d] [--json]`

What each feature or fix cost, end to end, from the ledger the Stop hook keeps
([work items](../concepts/metrics.md#cost-work_items-kaizen-cost)). `cost` lists the items by cost with
their kind, tokens and sessions, then the median per kind; `cost <item>` details one (`priced_share`:
tokens with a known model); `cost current` says what the turns are charged to right now. `--json`:
`{ items, summary }`.

## Evidence for a factory

### `evidence [--json] [--base <ref>]`

What Kaizen can prove about the current branch, for a [software factory](../concepts/factory.md) to check
before it accepts the pull request ([headless guide](../guides/headless.md)). Read-only. Exit **0** when
`ready`, **3** when not, **2** on an error — an unknown option, or a `--base` that is empty or names no
commit (an unset `$BASE` in a script never falls back silently). Without `--json`, the same facts as lines, one `✘` per
missing condition.

`--json` prints `kaizen.evidence/1`, a contract shared with the factory: these keys, in this order, are
pinned by a test; a field Kaizen has no record for is `null`, never guessed.

```json
{
  "schema": "kaizen.evidence/1",
  "repo": "/work/shop", "branch": "feat/SHOP-9-totals", "head": "<sha>", "base": "origin/main",
  "risk": "critical",
  "spec": { "path": "SPEC.md", "criteria_total": 2, "criteria_with_verify": 2 },
  "criteria": [
    { "id": "c23ae0b56", "text": "Totals are exact to the cent", "verify": "npm test -- totals", "status": "pass" },
    { "id": "c9b065ec0", "text": "A refund restores the stock", "verify": "npm test -- refund", "status": "pass" }
  ],
  "review": { "recorded": true, "head_reviewed": true, "sha": "<sha>", "at": "<ISO>", "model": "opus", "findings": null },
  "quality_gate": { "last": "green", "blocks": 1 },
  "weakening": { "findings": 0 },
  "friction": { "events": 2, "by_kind": { "push.asked": 1, "quality.blocked": 1 } },
  "cost": { "usd": 4.12, "tokens": 1830000, "by_model": { "opus": { "tokens": 1830000, "usd": 4.12 } } },
  "learnings": { "cited": ["docs/learnings/logic-errors/rounding.md"], "candidates": null },
  "ready": true, "missing": []
}
```

| Field | Source |
|---|---|
| `base` | `--base`, else `origin/<default branch>` when it exists, else the default branch |
| `risk` | the [risk tier](../concepts/gates.md#risk-tiers) in effect (1.6.0): the spec in effect's `Risk:` line, else `risk.default` (`routine`) — also without a spec; `null` when the line holds no tier (`Risk: high`: the gates apply `critical`, and `ready` is false). `null` from Kaizen 1.5.0, which had no tiers |
| `spec` | the spec in effect — the active delta spec the plan names (`Source spec:`), else the only active delta spec, else `SPEC.md`/`docs/SPEC.md`; `criteria_total`: its success criteria, read as the [frozen contract](../concepts/gates.md#the-frozen-contract) reads them; `criteria_with_verify`: those with a `verify:` line |
| `criteria` | the spec's success criteria (not the tasks'), in order: `id` (`c` + 8 hex digits of the text's SHA-1), `text`, `verify` (`null` without), `status` from the last [`criteria --run`](#criteria---json---run) — `pass` / `fail` when it ran on HEAD's content (any line changed since, as for the review: `not_run`), `not_run`, `no_verify`. `evidence` never runs a command |
| `review` | the branch's recorded review: `head_reviewed` when nothing changed between the reviewed tree and HEAD — **no line**, no `pr.ignore`; a binary change, an empty file, a mode change or a file deleted since count (stricter than the push gate's `review.max_unreviewed_lines`); only a scratch file that was in the reviewed tree but never committed is left out, and nothing is when the reviewed commit is gone; `sha` the HEAD it saw; `model` the model the hook saw run it (the persona's `model` parameter, or the session's last answer for the review skill), else `null`; `findings`: `null` (not counted yet) |
| `quality_gate` | `red` while the gate is on with blocks; else its last result on the branch (`quality.json`) **if it ran on HEAD's content** (the tree it checked, committed or not, is HEAD's): `green`, `red` (blocked or released); `unknown` when it never ran, the budget skipped a check, or commits came after it; `blocks` of that episode |
| `weakening` | the findings of `weakening scan --base <base>` (`null` without a merge base) |
| `friction` | the events logged on this branch, by `<gate>.<kind>` |
| `cost` | the branch's work item in the ledger (`kaizen cost`); `usd` `null` in the deprecated relative units; all `null` on the default branch (unattributed) |
| `learnings` | `cited`: learnings whose path is written in the spec, `tasks/plan.md`, `tasks/todo.md` or a commit message of the branch; `candidates`: `null` until harvesting is measured |

`ready` is true only when a review is recorded for the branch, covers HEAD, its verdict is not blocked (a
Critical finding), the `Risk:` line holds a tier, and — when the tier is `critical` — the spec has at
least one success criterion and every one has a `verify` in `pass`. At `exploration`, the push may go
out unreviewed, but `ready` still needs the review.
`missing` holds one sentence per failed condition, with what to do. Within `kaizen.evidence/1`, keys are
only added; a removal, a rename or a change of meaning gets a new schema.

## Pull requests (`gh` required)

All accept `--pr <n|url>` and `--repo owner/name`; by default the current branch's PR in the current
repository. Used by [`/kaizen:watch`](../guides/watch.md).

| Command | Does |
|---|---|
| `pr snapshot [--start] [--budget-seconds s] [--settle-seconds 300]` | full paginated read + analysis → verdict, attention items, checks, quiet time, budget; updates the local state |
| `pr watch [--interval 150] [--settle-seconds s]` | polls without tokens, exits with `KAIZEN_WAKE {…}` (exit 2 on error) |
| `pr mark --thread ID \| --comment ID \| --check NAME --disposition dispatched\|needs-human\|open [--note …]` | records an item as handled |
| `pr threads [--all]` | unresolved (or all) threads with full comments, and top-level comments, `ours` flagged |
| `pr reply --thread ID --body-file F` | replies in a thread, `<!-- kaizen -->` marker added |
| `pr resolve --thread ID` | resolves a thread |
| `pr comment --body-file F` | top-level comment, marker added |
| `pr update-branch` | updates the branch through the GitHub API **only if** GitHub says `BEHIND`, with the expected head SHA |
| `pr overlap --base <ref>` | local git only: PR files the base modified, moved or deleted since the merge base (`touched`), folders the base removed under a path the PR adds (`removed_dirs`), PR patches already in the base (`absorbed`), commits `behind`; `assess: true` when any is set |

`snapshot`'s `verdict`, first match wins — `pr watch` wakes Claude on every verdict from `terminal` to
`looks-ready`, and on the three `blocked-*`/`needs-human` ones only when the verdict changed:

| Verdict | Meaning |
|---|---|
| `terminal` | merged or closed |
| `budget` | the watch budget (`--budget-seconds`) is spent |
| `actionable` | an unhandled thread, comment or failing check on the head commit |
| `behind` · `conflict` | GitHub says the branch is behind the base, or conflicts with it |
| `looks-ready` | mergeable and clean, checks green, nothing pending, quiet for `--settle-seconds` |
| `blocked-failing` | checks finished, the failing ones all handled (dispatched or left to you) |
| `blocked-external` | the only checks pending wait for an approval (a fork's CI) |
| `needs-human` | checks finished, an item marked `needs-human` |
| `waiting` | checks still running |

`KAIZEN_GH` replaces `gh` (a binary or a Node script, used by the tests).

## Hook scripts

Registered by `hooks/hooks.json`, not meant to be called by hand (Claude calling `review-hooks.mjs`,
`contract-gate.mjs` or `weakening-gate.mjs` directly is refused):

| Script | Registered as |
|---|---|
| `review-hooks.mjs --heartbeat` | SessionStart: records that Kaizen's hooks fire (`doctor`'s `hooks` check) |
| `model-hooks.mjs --record` | SessionStart and PostModelSwitch: the session's model, for the build warning |
| `model-hooks.mjs --command` | UserPromptExpansion on `/kaizen:build` and `/kaizen:build-fork`: the build-on-another-model warning; `/kaizen:build-fork` refused while off or for `auto` ([The model hooks](../concepts/gates.md#the-model-hooks)) |
| `contract-gate.mjs --phase` | UserPromptExpansion on a `/kaizen:` command you type: `spec`, `plan`, `constraints` open the [frozen contract](../concepts/gates.md#the-frozen-contract) for the session, build/test/review commands freeze it |
| `secret-gate.mjs` | PreToolUse on Bash: no `git commit` adding a secret |
| `weakening-gate.mjs` | PreToolUse on Bash: a `git commit` that weakens verification is stopped once, then asks you ([No weakening](../concepts/gates.md#no-weakening)) |
| `review-gate.mjs` | PreToolUse: no unreviewed `git push` without your confirmation in Claude Code's prompt; no direct write to Kaizen's gate state, no `contract open` by Claude |
| `contract-gate.mjs` | PreToolUse on Write, Edit, MultiEdit, Bash: while frozen, a change to a criterion or to `CONSTRAINTS.md` is stopped once, then asks you |
| `post-edit.mjs` | PostToolUse on Write, Edit, MultiEdit, NotebookEdit: quality gate on, learnings brought back, contract frozen again on a code edit, the session's edited files kept |
| `review-hooks.mjs --evidence` | PostToolUse on Agent, Task, Skill: agent-skills' review recorded (persona) or marked (skill) |
| `quality-gate.mjs` | Stop: verification while the gate is on |
| `weakening-gate.mjs --stop` | Stop: the session's uncommitted changes that weaken verification, blocked once per findings set |
| `review-hooks.mjs --stop` | Stop: reads the review agent-skills' skill wrote this turn, and records it |
| `ledger-hook.mjs` | Stop: the turn's tokens charged to the work item |
| `run-bounded.mjs <ms> <command>` | internal: runs a command and kills its whole process tree on timeout |

The other scripts are modules the CLI loads: `lib.mjs`, `review-state.mjs`,
`learnings.mjs`, `agentskills.mjs`, `secrets.mjs`, `contract.mjs`, `weakening.mjs`, `doctor.mjs`,
`metrics.mjs`, `ledger.mjs`, `evidence.mjs`, `pr.mjs`, and `aliases.mjs`, which generates `commands/` and `agents/`
from agent-skills' commands and personas, plus `/kaizen:build-fork` and its `kaizen:fork-builder` agent
(`--check` fails when they differ).
