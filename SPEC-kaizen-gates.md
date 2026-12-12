# Spec: Kaizen 1.4.0 — two gates against the agent grading its own work

Status: in progress

> Spec and plan gates approved in advance by Angelo (headless run, 2026-12-12): no question asked,
> decisions below are the author's and flagged with their trade-off.

## Objective

agent-skills makes the spec's success criteria, the tasks' acceptance criteria and `CONSTRAINTS.md` the
agent's working contract, and asks it never to lower the bar (`constraint-driven-development`: "the only
thing standing between it and main is a test suite the agent also wrote"). Kaizen enforces; it adds two
hooks so that the agent cannot quietly move the goalposts or weaken the checks that grade it:

1. **Frozen contract** — while building, an edit that removes or rewords a success criterion of the
   active spec, an acceptance criterion of `tasks/`, or changes `CONSTRAINTS.md` (or a path the user
   freezes) is stopped. Reading stays free.
2. **No weakening** — a `git commit` (and, once, the end of a turn) that weakens verification is
   stopped: tests deleted or disabled, assertions removed from a test, coverage/quality thresholds
   lowered, CI jobs disabled or made non-blocking.

Both follow the review gate's override: stopped once, Claude asks the user; the same change retried
reaches Claude Code's own permission prompt, which only the user answers; refused in bypass mode.

Users: whoever runs Claude Code with Kaizen; especially long builds (`/kaizen:build auto`) and CI repairs
(`/kaizen:watch`), where the cheap road to green is the tempting one.

## Design decisions (and trade-offs)

- **Phase.** The contract is *open* in a session after the user types `/kaizen:spec`, `/kaizen:plan` or
  `/kaizen:constraints` (UserPromptExpansion, user-typed only: Claude cannot open it), and *frozen*
  otherwise: after any build/test/review command, with no command at all, and as soon as the session
  edits a code file (the build started in plain words). `node $K contract open` in the user's terminal
  opens it repository-wide (headless factories); Claude running it is refused.
  Trade-off: a spec refined over several turns after code was edited needs `/kaizen:spec` again.
- **What is frozen.** `SPEC.md`, `docs/SPEC.md`, `SPEC-<change>.md`, `spec/**/*.md`: the bullets of a
  `Success Criteria` / `Acceptance Criteria` section. `tasks/**/*.md`: the items of each
  `**Acceptance criteria:**` block. Checkbox state is ignored (the build ticks them); adding a criterion
  is allowed (it raises the bar); removing or rewording one is not. `CONSTRAINTS.md`: every line except
  the `Measured` section (the ratchet updates it) and `Last reviewed:` — any change, additions included
  (a new Exceptions row lowers the bar). `contract.frozen` globs: the whole file, any change.
  A file that does not exist yet, or has no such section, has no contract: creating it is free.
- **How an edit is judged.** Write/Edit/MultiEdit: the file after the edit is rebuilt and both contracts
  compared — never a guess from `old_string`. Bash cannot be simulated: a command that writes an
  existing contract file (redirection, `sed -i`, `tee`, `mv`/`cp` onto it, `rm`, `git checkout`/`restore`,
  inline scripts that open it for writing) is stopped. Heuristic, documented.
- **Weakening heuristics** run on the diff about to be committed (`commitPlan` of the secret gate, `-M`
  renames, test files moved by basename paired), per file and **net**: a refactor that moves or rewrites
  assertions keeps its count and passes. Kinds: `test_deleted`, `test_disabled` (skip/only/todo markers
  across JS/TS, Python, Go, JVM, .NET, Rust, Ruby, PHP, Swift), `tests_removed`, `assertions_removed`,
  `threshold_lowered` (coverage keys lowered or removed, `max-warnings`-style keys raised),
  `ci_disabled` (`continue-on-error: true`, `allow_failure: true`, `if: false`, a workflow deleted),
  `ci_step_removed` (net check commands removed from CI), `failure_ignored` (`|| true` on a check
  command in CI, `package.json`, Makefile). Suppression comments and stubs are left to agent-skills'
  floor guard (`/kaizen:constraints`), which runs in the repository's own pre-commit and CI.
- **End of turn.** A Stop hook cannot ask the user: it blocks once per distinct set of findings in the
  files this session edited (uncommitted), then lets the turn end; Claude must report it.
- **CI.** `node $K weakening scan --base origin/main` runs the same analysis on a branch (exit 1): the
  answer to "a hook is bypassed by a script".

## Success Criteria

- An Edit that rewords or removes a success criterion of `SPEC.md` while frozen exits 2 with a message
  telling Claude what to do instead; the identical retry returns `permissionDecision: "ask"`; bypass mode
  exits 2 both times.
- Ticking `- [ ]` → `- [x]` in a task's acceptance criteria, adding a criterion, editing any other
  section, creating a new spec, are allowed while frozen.
- After the user types `/kaizen:spec` (or `plan`, `constraints`) in the session, the same edit passes;
  after a code file is edited or `/kaizen:build` is typed, it is frozen again.
- `CONSTRAINTS.md`: a changed threshold or a new Exceptions row is stopped; the `Measured` section is free.
- A Bash command writing an existing contract file is stopped; reading it (`cat`, `grep`) is not.
- A `git commit` whose changes add `it.skip`/`@Disabled`/`t.Skip`/…, delete a test file, remove tests or
  assertions (net), lower a coverage threshold, or add `continue-on-error: true` / `allow_failure: true`
  / `|| true` to a check, exits 2 listing each finding (file, line, kind); the identical retry asks.
- Moving a test file, renaming a test, replacing an assertion by another, raising a threshold, do not stop.
- The Stop hook blocks once per findings set in this session's edited files, then lets the turn end.
- `contract.enabled` / `weakening.enabled` turn each gate off; `contract.frozen`, `weakening.tests`,
  `weakening.ci`, `weakening.ignore` extend or narrow the paths.
- Direct writes to the new state files and manual calls of the hooks' private modes are refused.
- `kaizen doctor` reports each gate's wiring (hooks.json) and configuration; `kaizen weakening scan` and
  `kaizen contract status|open|close` exist; friction of both gates appears in `metrics`.
- Every existing test still passes, none weakened; the docs listed in the request are updated, with the
  limits stated.

## Boundaries

- Always: fail open on internal errors; inactive outside a Kaizen repository.
- Never: edit `plugins/kaizen/agent-skills/`; push, open a PR or merge.

## Out of Scope (Deferred)

- Hidden acceptance scenarios the agent cannot read: the factory around Kaizen's job.
- Semantic weakening (`toEqual(x)` → `toBeTruthy()`), suppression comments (floor guard's job).
