# Implementation Plan: Kaizen 1.5.0 — driven by a software factory

Source spec: SPEC-kaizen-factory.md

## Overview

One resolver for the state folders in `lib.mjs` (three scopes, migration, atomic writes), every reader
and writer routed through it, the review gate's protection extended to the new folders, then
`kaizen evidence` built on recorded facts (review model, last quality-gate result per branch, friction
per branch), `status --json` pinned, and the headless guide with the documentation. Test first at each
step.

## Architecture Decisions

- `stateFile(root, name)` in `lib.mjs` is the only way to a state path: the scope comes from the file
  name (a table), so callers keep `readState(root, 'reviews.json')` unchanged.
- Folders resolved once per process and root (`git rev-parse --git-dir --git-common-dir`): the hooks run
  on every tool call.
- Migration runs inside the resolver, claim by `rename` to a unique name, so the concurrent Stop hooks
  never move a file twice.
- `evidence` is a pure assembly in `scripts/evidence.mjs` over existing readers (`readAgentSkills`,
  `contractOf`, `readLedger`/`itemCosts`, `findWeakening`) — no new heuristic.
- Learnings: `docs/learnings/logic-errors/skill-allowed-tools-body-mismatch.md` — applies if a skill's
  body starts calling `evidence` (the setup skill's `status` call is unchanged: no skill body changes in
  this plan, so no `allowed-tools` change).

## Task List

### Phase 1: State
- [ ] Task 1: state resolver, scopes, migration, atomic writes (lib.mjs) and every caller
- [ ] Task 2: protection of the new folders (review gate) and `state.dir` as a loosening

### Checkpoint: State
- [ ] Full suite green; worktree created then removed keeps friction and cost

### Phase 2: Evidence
- [ ] Task 3: recorded facts — review model, quality.json per branch, friction branch
- [ ] Task 4: `kaizen evidence` (JSON contract, text, exit codes) and `status --json` schema/state

### Checkpoint: Evidence
- [ ] Contract tests green (`contracts.test.mjs`), key set pinned

### Phase 3: Docs and release
- [ ] Task 5: headless guide, factory.md, every reference page, READMEs, CHANGELOG, 1.5.0, CLAUDE.md

### Checkpoint: Complete
- [ ] All success criteria of SPEC-kaizen-factory.md met; review recorded; pushed by Claude

## Risks and Mitigations

| Risk | Impact | Mitigation |
|------|--------|------------|
| Tamper protection silently misses the new folder | High | Tests duplicated for the new location before the move |
| The installed 1.4.1 hooks of this session still use `.kaizen/state/` | Med | Never run the new CLI in this worktree before the push; `evidence` after |
| Windows: rename over an open file (EPERM) | Med | Atomic write falls back to a direct write |
| macOS `/var` vs `/private/var` in worktree paths | Low | Compare real paths in tests |
| Weakening gate on test refactors | Low | Paths replaced, never assertions removed |

## Open Questions

- None (gates pre-approved; decisions in the spec).
