# Implementation Plan: Kaizen 1.6.0 — risk tiers and executable criteria

Source spec: SPEC-risk-and-criteria.md

> Step 1's plan (SPEC-kaizen-factory.md, Tasks 1–5 of tasks/todo.md) is in this file's git history; its
> tasks stay in tasks/todo.md, done. This plan adds Tasks 6–12.

## Overview

One resolver in `agentskills.mjs` gives the spec in effect, its tier and its criteria (with their `verify`);
every consumer reads it — the push gate, the frozen contract, no-weakening, `status`, `evidence`, `criteria`,
the post-edit hook, `metrics`. The runs of `kaizen criteria --run` and the practices seen by the review hook
are recorded facts in the branch scope, protected like the reviews. Test first at each step.

## Architecture Decisions

- `specInEffect` moves from `evidence.mjs` to `agentskills.mjs`; `riskOf(root, config)` returns
  `{ tier, declared, spec, invalid }`; `readRisk(text)` reads one file's header (shared with the contract and
  no-weakening, which read a file's text, not the repository).
- The criteria reader stays `contract.mjs` `contractOf` (the frozen contract's reading, the one `evidence`
  already counts): it now returns `checks: [{ text, verify }]` beside `items`, and `risk` for a spec.
- `criteria.mjs` (new): ids, statuses from `criteria.json`, the run (`lib.mjs` `runBounded`).
- The push decision stays in `review-state.mjs` `decidePush`: the tier sets the ceiling and `confirm`; the
  hook (`review-gate.mjs`) only turns `confirm` into Claude Code's prompt.
- `criteria.json`, `practices.json` join `STATE_SCOPES` (branch) and `TAMPER` (list entries: `shell.mjs`
  stays frozen).
- Learnings: `docs/learnings/logic-errors/skill-allowed-tools-body-mismatch.md` — no skill body changes
  here (`criteria` is called by nobody's skill), so no `allowed-tools` change; checked again in Task 12.

## Task List

### Phase 1: The tier
- [x] Task 6: resolver, configuration, friction carries the tier, `evidence.risk`
- [x] Task 7: push gate by tier, practices recorded, state protection
- [x] Task 8: the tier in the frozen contract, `risk_lowered`, configuration loosening

### Checkpoint: Tier
- [x] `node --test plugins/kaizen/tests/risk.test.mjs` and the full suite green

### Phase 2: Executable criteria
- [x] Task 9: `verify:` in the contract reader, `kaizen criteria`, `criteria.json`, `evidence.criteria`
- [x] Task 10: `status` (tier, hints, practices) and the post-edit reminders

### Checkpoint: Criteria
- [x] `node --test plugins/kaizen/tests/criteria.test.mjs` and the full suite green

### Phase 3: Measure and release
- [x] Task 11: `metrics.by_risk`
- [x] Task 12: documentation, 1.6.0, CLAUDE.md

### Checkpoint: Complete
- [ ] Every success criterion of SPEC-risk-and-criteria.md passes (`node $K criteria --run` after the push)
- [ ] Review recorded (code-reviewer persona); pushed by Claude; PR to feat/kaizen-in-a-factory

## Risks and Mitigations

| Risk | Impact | Mitigation |
|------|--------|------------|
| The live 1.4.1 hooks keep their state in `.kaizen/state/`; the worktree's CLI migrates it away | High | Never run the worktree's CLI in the worktree before the push; tests use temp repos |
| Critical push denied in headless runs (nobody answers the prompt) | Med | Documented in the headless guide: route the prompt to a person or the person pushes |
| `verify:` line read as a criterion by an older reader | Med | Indented non-bullet line: the 1.5 reader folds it into the item; tests cover both |
| Weakening gate on edited test expectations (`risk: null` → tier) | Low | Assertions replaced, never removed |
| `metrics` slower (one more git read per change) | Low | One `git cat-file --batch` for every change |

## Open Questions

- None (gates pre-approved; decisions in the spec).
