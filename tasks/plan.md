# Implementation Plan: Kaizen 1.7.0 — the loop that learns, a measured reviewer, the stops at the forge

Source spec: SPEC-learning-loop-and-forge.md

> Step 2's plan (SPEC-risk-and-criteria.md, Tasks 6–12 of tasks/todo.md) and step 1's (Tasks 1–5) are in
> this file's git history; their tasks stay in tasks/todo.md, done. This plan adds Tasks 13–18.

## Overview

The hooks record a little more in the append-only friction log (a failure signature, the review's findings,
the files of a weakening stop); one module (`learn.mjs`) turns that log, the review history and the inbox
into candidates, and records the decisions; `status`, `evidence` and the `learn` skill read it. The
reviewer evaluation is a harness beside the end-to-end evals, sharing their `claude -p` launcher and the
review parser. The forge guide and the freeze policy are documentation. `metrics` gains two read-only
measures. Test first at each step.

## Architecture Decisions

- `findingsOf(text)` lives in `review-state.mjs` beside `verdictOf`: the hook, `evidence` and the harness read
  a review one way.
- `learn.mjs` (new): `suggestions(root, { since, withCommits })`, `decide(root, ids, outcome)`, the inbox
  reader; `learn-candidates.json` joins `STATE_SCOPES` (shared). The inbox folder is `stateDir(root,
  'shared')/inbox`; its protection is a `TAMPER` list entry (`shell.mjs` stays frozen).
- `evals/reviewer/harness.mjs` (new): case loading, scoring, judge parsing, compare, build-from-repo, run;
  the CLI (`kaizen evals reviewer …`) dispatches to it. `evals/run.mjs` exports its launcher (environment
  stripping shared).
- `metrics.mjs`: `prsFromGitHub` reads `headRefName`, `mergeCommit`, `author`, `reviews`; two functions
  `costPerChange` and `waits`; `fake-gh.mjs` answers `pr list` and `api …/actions/…`.
- Learnings: `docs/learnings/logic-errors/skill-allowed-tools-body-mismatch.md` — the `learn` skill's body
  gains `node "$K" learn suggest|decide` (covered by `Bash(node:*)`) and keeps `AskUserQuestion` for the
  `multiSelect`: its `allowed-tools` already lists both; checked again in Task 18.

## Task List

### Phase 1: The loop that learns
- [x] Task 13: the hooks record a signature, the findings, the files; `findingsOf`; `quality.cleared`
- [x] Task 14: `learn suggest` / `learn decide`, the inbox and its protection, `status`, `evidence`, the skill

### Checkpoint: Learning loop
- [x] `node --test plugins/kaizen/tests/learn.test.mjs` and the full suite green

### Phase 2: The measured reviewer
- [x] Task 15: harness (cases, scoring, judge, compare, run), shipped dojo cases
- [x] Task 16: `kaizen evals reviewer build-from-repo`

### Checkpoint: Reviewer
- [x] `node --test plugins/kaizen/tests/reviewer-eval.test.mjs` and the full suite green

### Phase 3: Measure, forge, release
- [ ] Task 17: `metrics.cost_per_change` and `metrics.waits`
- [ ] Task 18: freeze policy, forge guide, documentation, 1.7.0, CLAUDE.md

### Checkpoint: Complete
- [ ] Every success criterion of SPEC-learning-loop-and-forge.md passes (`node $K criteria --run` after the push)
- [ ] Review recorded (code-reviewer persona); pushed by Claude; PR to feat/risk-and-executable-criteria

## Risks and Mitigations

| Risk | Impact | Mitigation |
|------|--------|------------|
| The live 1.4.1 hooks keep their state in `.kaizen/state/`; the worktree's CLI migrates it away | High | Never run the worktree's CLI in the worktree before the push; tests use temp repos |
| The live 1.4.1 review gate refuses Bash commands naming its state files or `review-hooks.mjs` | Med | Read/Write tools for those files; no heredoc holding the names |
| A shipped case's diff trips the secret gate or the absolute-path contract | Med | No case from `secrets.mjs`; the contract test runs over the cases |
| `gh` fields not checked against the live API | Med | Missing field → no data, never a crash; documented as unverified |
| A test file in a bug case gives the bug away | Med | Built from the fix's non-test files; a test asserts it for every shipped case |

## Open Questions

- None (gates pre-approved; decisions in the spec).
