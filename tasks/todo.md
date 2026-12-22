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
- [ ] Persona review with a `model` parameter records it; skill review records the transcript's model; otherwise null
- [ ] Green, blocked and released gates leave `quality.json` with `last` and `blocks`
- [ ] Every friction event logged on a branch carries `branch`

**Verification:**
- [ ] Tests pass: `node --test plugins/kaizen/tests/review.test.mjs plugins/kaizen/tests/gate.test.mjs plugins/kaizen/tests/friction.test.mjs`

**Dependencies:** Task 1

**Files likely touched:**
- `plugins/kaizen/scripts/review-state.mjs`, `review-hooks.mjs`, `quality-gate.mjs`, `lib.mjs`

**Estimated scope:** S

## Task 4: `kaizen evidence` and `status --json`

**Description:** `scripts/evidence.mjs` assembles `kaizen.evidence/1`; the CLI prints JSON or text and
exits 0/3/2; `status --json` gains `schema` and `state`.

**Acceptance criteria:**
- [ ] Exact key set of `kaizen.evidence/1` pinned by a test
- [ ] Exit 0 on a branch reviewed at HEAD; 3 with a commit after the review, without a review, or with a blocked verdict; `missing` says why
- [ ] Unknown fields are null; cost, friction, weakening and cited learnings come from recorded facts
- [ ] `status --json` has `schema: "kaizen.status/1"`, `state`, `next[].command`/`why`

**Verification:**
- [ ] Tests pass: `node --test plugins/kaizen/tests/evidence.test.mjs plugins/kaizen/tests/cli.test.mjs plugins/kaizen/tests/contracts.test.mjs`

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
- [ ] `docs/guides/headless.md` with a runnable minimal orchestrator; factory.md: no push nor code by the orchestrator, PR refused without a ready evidence
- [ ] features, cli, configuration, state-and-files, troubleshooting, README, positioning, CHANGELOG, CLAUDE.md updated

**Verification:**
- [ ] Tests pass: `node --test plugins/kaizen/tests/*.test.mjs`

**Dependencies:** Tasks 1–4

**Files likely touched:**
- `plugins/kaizen/docs/**`, `plugins/kaizen/README.md`, `plugins/kaizen/CHANGELOG.md`
- `plugins/kaizen/.claude-plugin/plugin.json`, `.claude-plugin/marketplace.json`, `CLAUDE.md`, `README.md`

**Estimated scope:** M
