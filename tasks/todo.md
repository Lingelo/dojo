# Tasks: Kaizen 1.4.0 gates

## Task 1: contract.mjs

**Description:** What is frozen in a file, the file after a Write/Edit/MultiEdit, whether the contract
changed, whether a Bash command writes a contract file, and the session phase.

**Acceptance criteria:**
- [x] Success criteria bullets of a spec and acceptance blocks of tasks extracted, ticks ignored
- [x] Removing or rewording a criterion is a change; adding one or ticking is not
- [x] CONSTRAINTS.md: any change but Measured / Last reviewed is a change
- [x] Bash writes detected (redirection, sed -i, tee, mv/cp target, rm, git checkout/restore), reads not

**Verification:**
- [x] Tests pass: `node --test plugins/kaizen/tests/contract.test.mjs`

**Dependencies:** None

**Files likely touched:**
- `plugins/kaizen/scripts/contract.mjs`
- `plugins/kaizen/tests/contract.test.mjs`

**Estimated scope:** M

## Task 2: weakening.mjs

**Description:** Parse a unified diff and report the moves that weaken verification, net per file.

**Acceptance criteria:**
- [x] Each kind of the spec detected on a fixture diff
- [x] Moves, renames, swapped assertions and raised thresholds produce no finding

**Verification:**
- [x] Tests pass: `node --test plugins/kaizen/tests/weakening.test.mjs`

**Dependencies:** None

**Files likely touched:**
- `plugins/kaizen/scripts/weakening.mjs`
- `plugins/kaizen/tests/weakening.test.mjs`

**Estimated scope:** M

## Task 3: contract gate hook

**Description:** PreToolUse on Bash/Write/Edit/MultiEdit; `--phase` on UserPromptExpansion; post-edit
closes the phase on a code edit and records the session's edited files.

**Acceptance criteria:**
- [x] Stopped once, then ask, bypass refused; open phase lets it through; code edit closes it

**Verification:**
- [x] Tests pass: `node --test plugins/kaizen/tests/contract.test.mjs`

**Dependencies:** Task 1

**Files likely touched:**
- `plugins/kaizen/scripts/contract-gate.mjs`
- `plugins/kaizen/scripts/post-edit.mjs`
- `plugins/kaizen/scripts/lib.mjs`

**Estimated scope:** M

## Task 4: weakening gate hook

**Description:** PreToolUse on `git commit`, Stop once per findings set; tamper list extended.

**Acceptance criteria:**
- [x] Commit weakening stopped once then asks; clean commit passes; Stop blocks once then lets go

**Verification:**
- [x] Tests pass: `node --test plugins/kaizen/tests/weakening.test.mjs plugins/kaizen/tests/review.test.mjs`

**Dependencies:** Task 2

**Files likely touched:**
- `plugins/kaizen/scripts/weakening-gate.mjs`
- `plugins/kaizen/scripts/review-gate.mjs`

**Estimated scope:** M

## Task 5: config, doctor, CLI, metrics, hooks.json

**Description:** The gates wired and visible.

**Acceptance criteria:**
- [x] `contract` and `weakening` config keys; doctor checks; CLI commands; friction in metrics

**Verification:**
- [x] Tests pass: `node --test plugins/kaizen/tests/*.test.mjs`

**Dependencies:** Tasks 3, 4

**Files likely touched:**
- `plugins/kaizen/scripts/lib.mjs`
- `plugins/kaizen/scripts/doctor.mjs`
- `plugins/kaizen/scripts/kaizen.mjs`
- `plugins/kaizen/scripts/metrics.mjs`
- `plugins/kaizen/hooks/hooks.json`

**Estimated scope:** M

## Task 6: documentation and release

**Description:** Every page the request lists, the diagrams, 1.4.0.

**Acceptance criteria:**
- [x] gates.md, features.md, configuration.md, troubleshooting.md, README, positioning.md, CHANGELOG, CLAUDE.md
- [x] Limits stated honestly

**Verification:**
- [x] Tests pass: `node --test plugins/kaizen/tests/*.test.mjs`

**Dependencies:** Task 5

**Files likely touched:**
- `plugins/kaizen/docs/**`
- `plugins/kaizen/README.md`
- `plugins/kaizen/CHANGELOG.md`
- `CLAUDE.md`

**Estimated scope:** M
