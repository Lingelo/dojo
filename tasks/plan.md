# Implementation Plan: Kaizen 1.4.0 — frozen contract and no-weakening gates

Source spec: SPEC-kaizen-gates.md

## Overview

Two pure libraries (`scripts/contract.mjs`, `scripts/weakening.mjs`), two hook scripts
(`contract-gate.mjs`, `weakening-gate.mjs`), shared override state in `lib.mjs`, then config, doctor,
CLI, metrics, hooks.json, diagrams and docs. Test first at each step.

## Architecture Decisions

- Libraries are pure (text in, findings out) so the heuristics are unit-tested without git; the hooks
  only gather inputs and decide.
- One override mechanism for both gates (`gateOffer` in `lib.mjs`, `gate-offers.json`), the review
  gate's two steps.
- The phase lives in `.kaizen/state/phase.json`, written only by the UserPromptExpansion hook, the
  post-edit hook (close on code edit) and the CLI; review-gate's tamper list covers it.

## Task List

### Phase 1: Libraries
- [ ] Task 1: contract.mjs — contract extraction, edit simulation, comparison, Bash writes, phase
- [ ] Task 2: weakening.mjs — diff parsing and findings

### Checkpoint: Libraries
- [ ] Unit tests green

### Phase 2: Hooks
- [ ] Task 3: contract-gate.mjs (PreToolUse + --phase) and post-edit phase close / session edits
- [ ] Task 4: weakening-gate.mjs (PreToolUse commit + --stop), tamper list

### Checkpoint: Hooks
- [ ] Gate tests green, full suite green

### Phase 3: Surface
- [ ] Task 5: config keys, doctor checks, CLI (`contract`, `weakening`), metrics friction, hooks.json
- [ ] Task 6: docs, diagrams, README, CHANGELOG, version 1.4.0, CLAUDE.md

### Checkpoint: Complete
- [ ] Full suite green, own weakening scan clean on the branch, review recorded

## Risks and Mitigations
| Risk | Impact | Mitigation |
|------|--------|------------|
| False positives stop legitimate work | High | net counts, renames paired, ticks ignored, one-step override, `ignore` globs, documented |
| UserPromptExpansion not fired in `claude -p` | Med | `node $K contract open` from the user's terminal; stated as a limit |
| Own tests trip the gate | Low | fixtures assembled at runtime |
