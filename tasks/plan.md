# Implementation Plan: Kaizen 1.7.1 — a review that asks for changes is never recorded as ready

Source spec: SPEC-review-verdict.md

> The plans of 1.5.0 to 1.7.0 (Tasks 1–18) are in this file's git history; their tasks stay in
> tasks/todo.md, done. This plan adds Tasks 19–22.

## Overview

First the reader (`verdictOf`, `findingsOf`), driven by the real reviews; then when it is called (the Stop hook,
the background persona, the frozen tree); then what the record means (push gate, `evidence`, `status`); then the
documentation. Test first at each step.

## Architecture Decisions

- One reader, `review-reader.mjs` (re-exported by `review-state.mjs`, as its callers import it), for the hooks,
  `evidence` and the reviewer evaluation.
- `review-turns.mjs` (new) reads the transcript: the work launched since the mark, what is still running, the
  report a notification carries. The hook and the push gate both call its `settleReview`.
- `reviewHolds(rec)` (review-state.mjs) says why a recorded review does not clear a branch: `evidence` and
  `status` share it.
- Learnings: `docs/learnings/logic-errors/skill-allowed-tools-body-mismatch.md` read, no skill changes here.

## Task List

### Phase 1: Read
- [x] Task 19: the reader — French, bold items, negation, `unread`

### Checkpoint: Reader
- [x] `node --test plugins/kaizen/tests/review-reader.test.mjs` and the full suite green

### Phase 2: Record
- [x] Task 20: the message that ends the review, the background persona, the frozen tree
- [x] Task 21: the push gate, `evidence` and `status` on what is recorded

### Checkpoint: Record
- [x] The full suite green

### Phase 3: Release
- [x] Task 22: documentation, CHANGELOG, 1.7.1

### Checkpoint: Complete
- [ ] Review by the code-reviewer persona, in the foreground, two passes at most; its text compared with the record
- [ ] Branch pushed, PR to main, not merged

## Risks and Mitigations

| Risk | Impact | Mitigation |
|------|--------|------------|
| `background_tasks` not observed live | High | The transcript decides too; an interim text is `unread`, never `ready` |
| Approving reviews blocked by a wider reader | High | Six real approving reviews as fixtures |
| The installed 1.7.0 has the bug: the review skill would record this run's final report | High | Persona in the foreground, English template asked for, record compared |
| Risk critical: the installed gate asks a person at each push | Med | Not bypassed: if refused, the commands are left in the report |

## Open Questions

- None (gates pre-approved; decisions in the spec).
