# Spec Delta: Kaizen 1.5.0 — driven by a software factory

Status: active

> Spec and plan gates approved in advance by Angelo (headless run, 2026-12-22: "vas-y pour tout"): no
> question asked; the decisions below are the author's, each with its trade-off.

## Objective

Kaizen should be the reliable engine of the generator in a software factory, then in a dark factory
(agents running unattended), without leaving its scope: gates, memory, PR follow-up, measure — up to a
pull request that looks ready ([docs/concepts/factory.md](plugins/kaizen/docs/concepts/factory.md)).

What the author's own factory showed (sessions `claude -p` started by an orchestrator with home-made
prompts): the review gate saw nothing (the orchestrator pushed outside Claude Code), the frozen contract
slept (no `SPEC.md`/`tasks/`), no learning was ever written, and `.kaizen/state/` (friction, cost ledger)
vanished with each disposable worktree. This change gives the factory what it needs to drive Kaizen and
to check its work, and nothing more:

1. **State that survives worktrees** — the measure and the records live under git's common directory.
2. **`kaizen evidence`** — one stable JSON (`kaizen.evidence/1`) the factory reads before it accepts a PR.
3. **A headless guide** — how an orchestrator drives the whole flow without going around the generator.
4. **`status --json` as a contract** — the next command and why, for an orchestrator.

Users: whoever runs Kaizen from a script (`claude -p`), and the factory that consumes its output.

## Current Behavior

- Every state file lives in `<worktree>/.kaizen/state/` (lib.mjs `readState`/`writeState`, plus hard-coded
  paths in `ledger.mjs`, `quality-gate.mjs`, `doctor.mjs`, `kaizen.mjs`). Removing a worktree removes the
  friction log, the cost ledger, the recorded reviews.
- No single command says whether a branch is ready by Kaizen's standards; the factory has to combine
  `review status`, `gate status`, `cost`, `metrics`.
- `status --json` exists (`next: [{ command, why }]`) but its shape is not documented as a contract.

## New Behavior

### 1. State layout

| Scope | Where (default) | Files |
|---|---|---|
| **shared** (every worktree and the main clone) | `<git-common-dir>/kaizen/state/` | `friction.jsonl`, `ledger.jsonl`, `hooks-seen.json`, `pr/` |
| **branch** (one folder per branch, shared by the worktrees) | `<git-common-dir>/kaizen/state/branches/<slug>-<hash>/` | `reviews.json`, `push-offers.json`, `quality.json` |
| **worktree** (this checkout's sessions) | `<git-dir>/kaizen/state/` (git's own per-worktree folder: `.git/worktrees/<name>/` in a linked worktree, `.git/` in the main clone) | `gate.json`, `phase.json`, `gate-offers.json`, `session-edits.json`, `session-model.json`, `learnings-seen.json`, `review-pending.json`, `ledger-cursor.json` |

- `<slug>` is the branch name with every character outside `[A-Za-z0-9._-]` replaced by `-` (60 chars
  at most), `<hash>` the first 10 hex digits of the SHA-1 of the exact branch name: Windows-safe, and
  two branches differing only by case or by a forbidden character never share a folder. Detached HEAD:
  the branch scope falls back to the worktree folder.
- **`state.dir`** (configuration) moves the shared and branch scopes to a folder of the user's: absolute,
  `~/…`, or relative to the main clone's root. **`KAIZEN_STATE_DIR`** (environment, for a factory whose
  clones are themselves disposable) does the same for every repository on the machine, one sub-folder per
  repository (`<slug of origin URL or main-clone folder name>`). Worktree-scope files never move: they
  belong to the checkout and die with it.
- **Migration**: when `<worktree>/.kaizen/state/` holds state files (Kaizen ≤ 1.4), each is claimed by a
  rename (safe when the four Stop hooks race), then moved to its new scope: `.jsonl` appended, keyed
  maps merged (newer `at` wins), `reviews.json`/`push-offers.json` split per branch. The emptied folder is
  removed. Reading never creates a folder when there is nothing to migrate.
- Writes of JSON state are atomic (temporary file, then rename).
- Friction events carry the `branch` they were logged on (from 1.5.0; older events have none).
- The review gate's state protection covers the new locations (`kaizen/state/` under git, a custom
  `state.dir`), not only `.kaizen/state/`; changing `state.dir` is a loosening (contract gate): Claude
  could point the gates at a folder holding a forged review.

### 2. `kaizen evidence [--json] [--base <ref>]`

Read-only. The JSON is the shared contract below; without `--json`, the same facts as readable lines.
Exit **0** when `ready`, **3** when not, **2** on a usage or repository error.

```json
{
  "schema": "kaizen.evidence/1",
  "repo": "<path>", "branch": "<branch>", "head": "<sha>", "base": "<ref>",
  "risk": "exploration|routine|critical|null",
  "spec": { "path": "SPEC.md|null", "criteria_total": 0, "criteria_with_verify": 0 },
  "criteria": [ { "id": "…", "text": "…", "verify": "<command>|null", "status": "pass|fail|not_run|no_verify" } ],
  "review": { "recorded": true, "head_reviewed": true, "sha": "<sha>", "at": "<ISO>", "model": "<model|null>", "findings": 0 },
  "quality_gate": { "last": "green|red|unknown", "blocks": 0 },
  "weakening": { "findings": 0 },
  "friction": { "events": 0, "by_kind": {} },
  "cost": { "usd": 0, "tokens": 0, "by_model": {} },
  "learnings": { "cited": [], "candidates": 0 },
  "ready": true, "missing": ["…"]
}
```

Field sources (unknown → `null`, never guessed):

- `base`: `--base`, else the default branch's ref (`origin/<default>` when it exists, else `<default>`).
- `risk`: `null` (risk levels come in step 2).
- `spec`: the spec in effect — the active delta spec the plan names (`Source spec:`), else the only active
  delta spec, else `SPEC.md`/`docs/SPEC.md`; `criteria_total` = its success criteria (the frozen
  contract's reading); `criteria_with_verify` = 0 and `criteria` = `[]` until step 2 makes criteria
  executable.
- `review`: the branch's recorded review. `head_reviewed`: the reviewed tree equals HEAD's on every
  file HEAD holds — no line changed, no `pr.ignore` tolerance, unlike the push gate's
  `max_unreviewed_lines`. `sha`: the HEAD the review saw. `model`: the model the hook saw run the review
  (the persona's `model` parameter when given, else the session transcript's last model), else `null`.
  `findings`: `null` (no hook counts them yet).
- `quality_gate`: the branch's `quality.json`, written by the Stop hook — `green` (checks passed),
  `red` (blocked, or released after `max_blocks`), with the blocks of that last episode; `unknown` when
  the gate never ran on the branch.
- `weakening.findings`: `kaizen weakening scan --base <base>` on `base…HEAD`.
- `friction`: the events logged with this branch.
- `cost`: the branch's work item in the ledger (`kaizen cost`): `usd` is `null` when the pricing is in
  relative units (deprecated `review.cost_weights`); `by_model: { <family>: { tokens, usd } }`.
- `learnings.cited`: learnings (`docs/learnings/**.md`) whose path is written in the spec,
  `tasks/plan.md`, `tasks/todo.md` or a commit message of `base..HEAD`; `candidates`: `null` (step 3).
- `ready` = review recorded **and** `head_reviewed` **and** its verdict is not blocked (a Critical
  finding) **and**, when `risk` is `critical`, every criterion has a `verify` in `pass`. `missing` lists
  each condition that fails, as a sentence.

### 3. Headless guide

`plugins/kaizen/docs/guides/headless.md`: drive the whole flow from an orchestrator — one `claude -p`
per phase or one pass, the sentence that pre-approves the spec and plan gates, `contract open` / `close`
by the orchestrator (never by Claude), the review then the push **by Claude** so the gate sees it, the
persona review in a single pass (the review skill is only recorded when the turn ends),
`kaizen evidence` checked before the PR, the cost read back; a minimal orchestration script.
`docs/concepts/factory.md`: the orchestrator never goes around the generator (it does not push for it nor
write code), and the factory refuses a PR whose `evidence` is not ready.

### 4. `status --json`

Gains `"schema": "kaizen.status/1"` and `state: { shared, branch, worktree }` (the three folders); the
rest of its shape is documented and pinned by a test: `next[0].command` is the command to run,
`next[].why` the reason.

## Success Criteria

- A friction event and a ledger entry written from a linked worktree are still listed by `metrics`/`cost`
  from the main clone after `git worktree remove --force` of that worktree.
- A review recorded in a linked worktree is read by `review status` in another worktree that checks out
  the same branch afterwards; a `contract open` in one worktree does not open the contract in another.
- Kaizen ≤ 1.4 state in `<worktree>/.kaizen/state/` is moved to its new scope on first use, nothing lost:
  friction and ledger lines appended, reviews split per branch, the old folder removed.
- `state.dir` and `KAIZEN_STATE_DIR` move the shared and branch scopes; `status --json` and `doctor` name
  the folders in use.
- The review gate refuses a Write and a Bash redirection to `reviews.json` in the new branch folder, as it
  does under `.kaizen/state/`; a change of `state.dir` by Claude is stopped as a loosening.
- `kaizen evidence --json` prints exactly the keys of `kaizen.evidence/1` (pinned by a test) and exits 0 on
  a reviewed branch whose review covers HEAD, 3 when a commit came after the review, when there is no
  review, or when the verdict is blocked; `missing` names the reason.
- `review.model`, `quality_gate`, `friction` (by branch), `cost` and `learnings.cited` come from recorded
  facts; a field with no source is `null`.
- `status --json` carries `schema: "kaizen.status/1"`, `state` and `next[].command`/`why` (pinned by a test).
- `docs/guides/headless.md` exists with a runnable minimal orchestration script; `factory.md` says the
  orchestrator never pushes nor writes code for the generator and that a PR without a ready `evidence` is
  refused.
- The whole suite stays green (`node --test plugins/kaizen/tests/*.test.mjs`), on Linux, macOS and
  Windows, Node 18 and 22; no assertion removed.
- Every user-facing change is documented (features, cli, configuration, state-and-files, troubleshooting,
  concepts, READMEs, positioning, CHANGELOG, `CLAUDE.md`), version 1.5.0.

## Boundaries

- **Always**: test first; state paths only through `lib.mjs`; Windows-safe names; English in the repo.
- **Ask first** (pre-approved here, flagged in Decisions): committing `.kaizen/config.json` in dojo.
- **Never**: edit `plugins/kaizen/agent-skills/`; add a reading capability to `shell.mjs` (frozen: only
  Critical/Required bugs — a new protected path is a list entry, not a reading capability); merge,
  deploy, orchestrate, or push for the generator; change `kaizen.evidence/1` without documenting it.

## Decisions (and trade-offs)

- **Three scopes, not one shared folder.** Read-modify-write maps shared by parallel worktrees lose
  updates; per-branch files only race inside one branch (one worktree at a time, git forbids two), and
  session files stay with their checkout. Trade-off: three folders to explain (`state-and-files.md`).
- **Worktree scope under `git rev-parse --git-dir`.** Git removes `.git/worktrees/<name>/` with the
  worktree (`worktree remove`, `prune`): session state dies with the checkout, and nothing needs a key.
  Trade-off: in the main clone, worktree and shared scopes are the same folder (names never collide).
- **`phase.json` stays per checkout** (as today: it already lived in the worktree): a `contract open` for
  one factory job never opens another job's contract. Its `scope: "repository"` keeps its name for
  compatibility; it means "every session of this checkout".
- **`state.dir` as-is, `KAIZEN_STATE_DIR` per repository.** A repository's configuration names its own
  folder; a machine-wide variable must not mix repositories. Trade-off: two rules, documented together.
- **Migration by rename-claim**, not copy: concurrent hooks never migrate the same file twice.
- **`ready` also refuses a blocked verdict.** A review that found a Critical issue covers HEAD but is not
  "ready"; the contract's "review covers head" is read as "a review that lets the push out covers head".
- **`head_reviewed` is strict** (0 lines, no ignore list): the push gate tolerates 80 unreviewed lines
  for a human workflow; a factory accepting a PR unattended should not.
- **`criteria` stays `[]` in step 1** while `criteria_total` counts the real criteria: ids and the
  `verify` syntax belong to step 2, and fixing them now would bind it.
- **`learnings.cited` = paths written down**, the citation `post-edit.mjs` asks for; a learning brought
  back to the context but never written down is not counted as cited.
- **Kaizen initialized in dojo** (`.kaizen/config.json` committed, `verify.test` = Kaizen's suite): this
  repository's own gates were asleep, critique #1 applied to itself.
- **`shell.mjs` untouched**: the new protected locations are literals in `review-gate.mjs`.

## Out of Scope (Deferred)

- Risk levels (`risk`), executable criteria (`criteria`, `criteria_with_verify`) — step 2.
- Reviewer evaluation set, learnings candidates (`learnings.candidates`), cost per delivered feature and
  waiting times in `metrics` — step 3.
- A lock around per-branch read-modify-write: one worktree per branch makes it unnecessary today.
- Counting review findings (`review.findings`): needs the hook to parse the review's sections.
