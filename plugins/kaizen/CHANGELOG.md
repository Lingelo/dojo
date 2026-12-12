# Changelog

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versions: [SemVer](https://semver.org/).

## [Unreleased]

## [1.4.1] - 2026-12-12

Three targeted fixes of the Bash gates found in the 1.4.0 review, and one found while making them. The
Bash reader (`scripts/shell.mjs`) is not rewritten.

### Fixed
- **The secret and no-weakening gates' first filter** read the raw text: `Git commit` (macOS, Windows) or
  `git com''mit` skipped both gates. The filters now read the command flattened as the reader reads it
  (`shell.mjs` `flatCommand`/`mayCommit`: quotes, `$`, backslashes and line continuations dropped, `git`
  in any case), and so do the push gate's, the state-protection filters and the contract gate's
  (`r''m SPEC.md` passed it). Kept rather than removed: it saves ~15–25 ms per Bash command per gate.
- **Reading a line full of `#` was quadratic** (`a#` × 100 000: ~11 s, past the hook's timeout, so the
  command went through): now ~60 ms. Regexes run on the command's words that were quadratic too — two in
  the inline-script check (`open(` repeated, a long path-like word), three on `git commit`'s flags
  (`-nnn…n1`: 5 s, and 30 s killed the hook) — are linear: the reading budget cannot stop a regex.
- **Line continuations** (`\` at the end of a line) were kept as a newline inside the word: `git \⏎ push`,
  `git -C . \⏎ commit` or `sudo \⏎ git push` were not seen by any gate. They are removed as bash does,
  and an unquoted here-document's delimiter is compared after them (`EO\⏎F` ends `<<EOF`).
- **`case … in a)` inside `"$(…)"`** closed the substitution at `a)`, and what followed — a command, a
  here-document — was read as text. `case`/`esac` in command position are now followed in both readers;
  a word taken for a `case` that no `esac` closes (`a=(case b)`, `[[ x =~ (case) ]]`, `\|case`) makes the
  reader read the command again as 1.4.0 did. Checked against 1.4.0 on 210 000 random commands built
  from `case`, `esac`, parentheses, quotes, here-documents and pushes: the reader finds more in 712, less
  in 183 — all refused by `bash -n` as syntax errors, which run nothing.
- **A path thousands of folders deep** (`rm a/a/…/x; rm SPEC.md`) overflowed the stack while resolving
  its real path: an internal error, so the contract and weakening gates let the whole command through.
  The nearest existing folder is now found by halving, without recursion.

### Changed
- **Fail-closed reading budget**: the four Bash gates (secrets, no weakening, push, contract) stop
  reading a command after 3 s and block it with a clear message (`could not be read within 3 s, so it is
  blocked rather than let through unchecked`), logged as `unreadable` in `friction.jsonl` and counted in
  `metrics` (`friction.unreadable`). Before, a hook killed by its timeout let the command through. Shapes
  still slow to read (hundreds of unclosed here-documents, thousands of nested unclosed `"$(`) are
  blocked in ~3 s. Each reading of a command has its own budget; a gate turned off (`secrets.scan`,
  `weakening.enabled`, `review.require_before_push`) or out of its scope blocks nothing.
  `KAIZEN_READ_BUDGET_MS` can only lower the budget (tests). Other internal errors still let the command
  through.
- `docs/concepts/gates.md` Known limits updated; troubleshooting entry for the new stop.

## [1.4.0] - 2026-12-12

Two gates against the agent grading its own work
([The agent does not grade its own work](docs/concepts/gates.md#the-agent-does-not-grade-its-own-work)).
15 hook registrations (11 before).

### Added
- **Frozen contract** (`scripts/contract-gate.mjs`, PreToolUse on Write, Edit, MultiEdit, Bash;
  `scripts/contract.mjs`): while building, an edit that removes or rewords a success criterion of the
  spec (`SPEC.md`, `docs/SPEC.md`, `SPEC-<change>.md`, `spec/**/*.md`), an acceptance criterion of
  `tasks/`, or changes `CONSTRAINTS.md` (but its `Measured` section and `Last reviewed:` line) or a
  `contract.frozen` path, is stopped once so Claude asks you; the same change retried reaches Claude
  Code's permission prompt; refused in bypass mode. The file after the edit is rebuilt and both contracts
  compared; ticking a box and adding a criterion are free. A Bash command that writes an existing contract
  file is stopped (redirection, `sed -i`, `tee`, `mv`/`cp` onto it, `rm`, `git checkout`/`restore`, inline
  scripts).
- **The phase** (`contract-gate.mjs --phase`, UserPromptExpansion on the `/kaizen:` commands you type):
  `/kaizen:spec`, `/kaizen:plan`, `/kaizen:constraints` open the contract for the session; build, test and
  review commands — and the first code edit (`post-edit.mjs`) — freeze it again. `node $K contract open`
  / `close` from a terminal, for headless runs; `contract status` shows what is frozen.
- **No weakening** (`scripts/weakening-gate.mjs`, PreToolUse on Bash before `git commit`, and Stop;
  `scripts/weakening.mjs`): tests deleted or disabled (`skip`, `only`, `todo`, `xit`, `@Disabled`,
  `@pytest.mark.skip`, `t.Skip`, `#[ignore]`…), tests or assertions removed (net per file), coverage
  thresholds lowered or removed and `max-warnings`-style maximums raised, CI made non-blocking or disabled
  (`continue-on-error`, `allow_failure`, `if: false`, `when: never`, a workflow deleted, check steps
  removed), `|| true` on a check. A commit is stopped once, then asks you; the end of a turn whose
  uncommitted edits weaken verification is blocked once per findings set. Moves, renames and rewrites pass.
- `node $K weakening scan [--staged | --base <ref>]`: the same analysis by hand or in CI.
- Configuration `contract` (`enabled`, `frozen`) and `weakening` (`enabled`, `tests`, `ci`, `ignore`).
- `kaizen doctor`: `contract` and `weakening` checks — registered in `hooks.json`, on in the
  configuration, and what is frozen.
- `metrics` friction: `contract` and `weakening` (asked, confirmed, refused, blocked at Stop, by kind).
- **Kaizen's configuration protected**: an edit Claude makes to `.kaizen/config.json` or
  `config.local.json` that loosens a gate (turned off, a path ignored, a frozen glob removed, a `verify`
  command changed, invalid JSON) is stopped once then asks, whatever the phase; a Bash write to either
  file is stopped. Your own edits are never checked.

### Fixed (code review before release)
- The commit check reads the commit as git will record it, in a copy of the index: a deletion staged in
  an earlier call counts, a `git rm` in the same command too; a command that rewrites an analysed file
  and commits it in the same call is asked to commit apart.
- Bash writes: here-document bodies are data (an apostrophe no longer hides the next command), scripts
  fed to an interpreter by a here-document, `bash -c`, `sh <<EOF`, `eval`, `git -C`, `>|`, `open(…, 'r+')`
  are read; `perl -M… -ne` is a read.
- No weakening: `threshold`/`minimum`/`break` only in coverage configurations (JSON Schema, autoscalers
  are product data); parametrized refactors (`it.each`, `parametrize`…) pass; check commands counted per
  command (`lint && test`); `|| :` is caught, `|| true` after a cleanup is not; a regex's `.test(` and a
  Python `skip = 0` are not tests nor markers.
- Task acceptance headers also read as `**Acceptance criteria**:` and `### Acceptance criteria`.
- `/kaizen:constraints` stays open while it installs its tools (a code edit no longer freezes it); a
  build command typed also closes an opening made from a terminal.
- The state protection reads `node "$K" contract "open"` and `${K}` forms, `bash -c`, and an inline or
  here-document script calling the state writers (`setPhase`, `writeState`, `gateOffer`) — command by
  command, so a commit message or a `grep` naming them is not refused.
- `commitPlan` (secret and weakening gates) skips here-document bodies: a commit message given with
  `-F - <<EOF` that mentions `git commit -a` no longer widens what the commit is read as.
- `metrics` friction: `weakening.separate` (asked to commit apart) and `contract.by_contract.config`.
- Second review: the Bash reader moves to `scripts/shell.mjs`, shared by the four gates (`commitPlan`
  included): a here-string (`<<<`) or `$((1<<3))` no longer swallows the following lines — which hid a
  `git commit` from the secret gate —, a here-document without its closing line stays commands,
  comments, `if/then`, `{ …; }`, subshells, `sudo -u`, `timeout N` are read, `rsync --exclude` and
  `git restore --staged` are not writes. The configuration check compares the checks the quality gate
  really runs (detected ones included), `gate.targeted`, lowered budgets and timeouts, and protects the
  `.kaizen/` folder itself. The commit check reads paths from Claude's folder and `git commit <paths>`
  as git does (those paths only). `/kaizen:constraints` opens `CONSTRAINTS.md` only. The state
  protection's first filter is linear (a 25 KB command took 6.8 s).
- Third review: `git commit <paths>` narrows the commit only when every path exists (an odd `"` in a
  `$(cat <<'EOF' …)` message no longer hides a staged test deletion); `cd sub && git add …` before a
  commit is followed.
- Final review: `shell.mjs` `folders` / `bashWritesIn` give each command its folder (`cd`, `pushd`/`popd`,
  scoped to their subshell, `git -C`) to the contract, weakening and secret gates — `cd tasks && sed -i …
  todo.md`, `cd .kaizen && echo … > config.json`, `git -C sub commit`, `cd sub && git add k.env` (secret
  gate) are now read, a commit run in another repository is checked there. `git rm` and `git mv` before a
  `git commit <paths>` are simulated (a renamed test passes, a removed one stops). `git commit -e` takes
  no value. The contract gate skips, before any import, Bash commands that cannot write a file.
- The push gate reads pushes as commands (`shell.mjs` `gitPushes`), no longer the command's text: a
  commit message, a `git commit -F -` here-document or an `echo` naming `git push` is no longer stopped,
  and `bash -c "git push"`, `sh -c`, `eval`, `(git push)`, `"$(git push)"`, backticks, `bash <<EOF`,
  `if … then git push`, `git.exe` / `Git.exe` / `"C:\…\git.exe"`, `env -u X`, `nice -n 10`,
  `xargs -I {}`, `/usr/bin/env git`, `git pu''sh` are now caught. A push publishes no code — and passes
  — only when every push of the command is a dry run, a deletion, or the tags alone, its options read
  as git parses them (`-o -d` is a value, the last of `--x`/`--no-x` wins; through `xargs`, only a
  deletion or a dry run): `git push origin main --tags` and `git push origin :old main` are now stopped. Still not seen: a push from a script, a shell or git
  alias, a command built at run time, `pwsh`/`cmd` (documented in the gates' limits).
- The shared Bash reader (all four gates) reads command substitutions inside double quotes and
  backticks (`x="$(rm .kaizen/config.json)"` is a removal), lifts the here-document of Claude Code's
  commit form `-m "$(cat <<'EOF' … EOF)"` as data (an apostrophe, `1)` or backticks in the message are
  not commands) while `node -e`/`python3 -c`/`bash -c "$(cat <<'EOF' … EOF)"` still has its code read,
  takes a waiting here-document's body after the end of its own line (not inside a multi-line `$(…)`),
  reads `$'…'`, keeps backslashes inside double quotes as bash does, stops at sixteen nested
  substitutions, and no longer goes quadratic on substitutions or parentheses (20 000 `(` took 10 s,
  now 25 ms). Remaining gaps are listed in the gates' "Known limits".

### Changed
- The review gate's state protection covers the new state files (`phase.json`, `gate-offers.json`,
  `session-edits.json`), manual calls of the two gates' hooks, and `contract open` run by Claude.
- `post-edit.mjs` keeps the files each session edits (`session-edits.json`), for the Stop check.
- `lib.mjs`: `gateOffer` and `askUser`, the review gate's two-step override shared by the new gates.

## [1.3.0] - 2026-12-12

agent-skills 0.6.15 → 0.6.19 (addyosmani/agent-skills@57d90c8).

### Added
- **`/kaizen:a11y`** — agent-skills' accessibility audit (0.6.17: `accessibility-engineering` skill,
  WCAG 2.2 AA), generated like its other commands, and its persona **`kaizen:accessibility-auditor`** on
  Opus, effort `medium` (`PERSONA_RUNTIME`): unlike Lighthouse for `/kaizen:webperf`, axe-core and pa11y
  only catch part of WCAG, the rest is judgment; `medium`, not `high`, since a miss is not an exploit.
  `/kaizen:a11y` itself is in the build phase, next to `/kaizen:webperf` (`models.build`).
- **Delta specs** (agent-skills 0.6.16, `SPEC-<change>.md` for a change to a shipped feature, `Status:`
  line): `scripts/agentskills.mjs` reads them (`deltas`) and the plan's `Source spec:` line; `kaizen status`
  proposes `/kaizen:plan` while a delta is not implemented and no plan comes from it, or asks to choose
  when several are waiting — the check agent-skills' `/build auto` makes.
- A contract test holds every generated command to a phase of `PHASES`.

### Changed
- A delta spec and the Markdown under `spec/` (capability map and module specs, moved there by
  agent-skills 0.6.17) are planning files, like `SPEC.md`: learnings come back when they are written
  (`post-edit.mjs`), they are not code to review in `status`, and `metrics` counts the learnings they cite.
  Only Markdown: `spec/` also holds RSpec tests, which stay code.
- `kaizen status` no longer asks for `/kaizen:plan` when `tasks/plan.md` exists without `tasks/todo.md`:
  since agent-skills 0.6.18, `/plan` puts the tasks in the issue tracker the project names.

### Fixed
- A `/kaizen:` command name with digits (`a11y`) was cut at the first digit when looking up its phase, so
  `status` named no session for it; the contract tests read such names whole too.
## [1.2.0] - 2026-11-24

### Added
- **Models per phase** ([the loop](docs/concepts/the-loop.md#models-per-phase)): Opus to decide and to
  review, Sonnet to build, one session per phase with `SPEC.md` and `tasks/` carrying the context.
  - The personas run on a model of their own, written into `agents/` by `scripts/aliases.mjs`
    (`PERSONA_RUNTIME`): `kaizen:code-reviewer` and `kaizen:security-auditor` on Opus, effort `high`;
    `kaizen:test-engineer` and `kaizen:web-performance-auditor` on Sonnet. A contract test holds every
    persona to a model, and no command to one.
  - New `models` configuration key, off by default (`models.enabled: false`) until measured: with it,
    `kaizen status` and `/kaizen:setup` name, with the next command, the session to open for it
    (`claude --model sonnet --effort medium` for `/kaizen:build`) — advice, Kaizen never changes the model.
  - The quality gate escalates: from block `models.escalate_after` (2) on, its report asks for a subagent
    on Opus to find the root cause (or `/advisor opus`); the first escalation is logged as `escalated`
    in `friction.jsonl` and counted by metrics (`friction.quality.escalated`).
- **`evals/run.mjs --model <id> --effort <level>`**, passed to `claude -p`, for A/B runs on a pinned model.
- **A warning when `/kaizen:build` starts on another model than `models.build`** (with `models.enabled`):
  new `scripts/model-hooks.mjs`, registered on `SessionStart` and `PostModelSwitch` (`--record`: the
  session's model in `.kaizen/state/session-model.json`) and on `UserPromptExpansion` for `/kaizen:build`
  (`--command`: a `systemMessage`, never a block; the last answer's model in the transcript when none was
  recorded; silent when unknown). Eleven hook registrations.
- **`/kaizen:build-fork`**, off by default (`models.build_fork: false`): agent-skills' `/build`, one task,
  run with `context: fork` on the new `kaizen:fork-builder` agent (Sonnet, effort `medium`), both generated
  by `scripts/aliases.mjs`. Refused while off, and for `auto` (a fork cannot wait for an approval);
  `status` offers it next to the fresh session.
- **[Features](docs/features.md)**: every feature Kaizen adds, when it runs and how to turn it off; and
  **where the workflow files live**, at the top of [State and files](docs/reference/state-and-files.md).

### Changed
- **Models and efforts per phase revised** (`DEFAULT_CONFIG.models`, still off by default): effort `high`
  only where a miss costs the most later. Opus `medium` for ideate, spec and the other design commands,
  Opus `high` for plan; Sonnet `medium` for build, test, code-simplify, webperf and now debug (it moves to
  the build phase; the quality gate escalates it); Sonnet `low` for watch, learn and metrics; Opus
  `medium` for review and ship, Opus `high` for security. The escalation names its model and effort:
  new `models.escalate_to` (`opus`) and `models.escalate_effort` (`high`), passed as the Agent tool's
  `model` and `effort`. Personas: `kaizen:code-reviewer` Opus `medium` (was `high`),
  `kaizen:security-auditor` Opus `high`, `kaizen:test-engineer` Sonnet `medium`,
  `kaizen:web-performance-auditor` Sonnet `low`.
- **`kaizen cost` and metrics price each token type at its own price**: input, cache write (5-minute and
  1-hour), cache read and output, per model family (`fable`, `opus`, `sonnet`, `haiku`), at Anthropic's
  API list prices in $ (`scripts/ledger.mjs` `PRICES`, overridable with the new `cost.prices` key). Items
  gain `unit`, `cost_by_model` and `cost_by_type`. Before, every token weighed the same, so a cache read
  (1/100 of an output token on Opus 5.5) counted as much as an output token, with Sonnet at 3/5 of Opus
  instead of 1/2. Costs recorded before are re-priced on read: the ledger keeps the raw counts.

### Deprecated
- `review.cost_weights`: still honoured while `cost.prices` is empty, in the former relative units, and
  `kaizen cost` says it is deprecated.

## [1.1.0] - 2026-11-11

### Changed
- **agent-skills is embedded in Kaizen: one plugin to install.** The copy moves from
  `plugins/agent-skills/` to `plugins/kaizen/agent-skills/` (still unmodified, still updated by pull
  request). Its skills load as `kaizen:<skill>` (`plugin.json` `skills`), its personas as
  `kaizen:code-reviewer`, `kaizen:security-auditor`, `kaizen:test-engineer`,
  `kaizen:web-performance-auditor` (`agents/`, generated by `scripts/aliases.mjs` like the commands).
  `agent-skills@dojo` leaves the marketplace; `install settings` declares `kaizen@dojo` only.
- **`kaizen doctor`'s `agent_skills` check** shows the embedded version, and warns when
  `agent-skills@dojo` is still enabled (its skills would load twice).

## [1.0.0] - 2026-11-11

Kaizen is the engine around Addy Osmani's [agent-skills](https://github.com/addyosmani/agent-skills),
shipped next to it in the dojo marketplace: agent-skills does the work (spec, plan, build, test, review,
ship), Kaizen adds what it does not do — gates the agent cannot talk its way past, memory between
cycles, PR follow-up and measurement.

### Added
- **agent-skills' commands under `/kaizen:`**: `spec`, `plan`, `build`, `test`, `review`, `ship`,
  `constraints`, `code-simplify`, `webperf` — exact copies of its commands, generated by
  `scripts/aliases.mjs` and regenerated when agent-skills is synced.
- **Entry points onto agent-skills' skills that have no command**, generated by the same script:
  `/kaizen:ideate` (`interview-me`, `idea-refine`), `/kaizen:debug` (`debugging-and-error-recovery`),
  `/kaizen:adr` (`documentation-and-adrs`), `/kaizen:security` (`security-and-hardening`),
  `/kaizen:doubt` (`doubt-driven-development`), `/kaizen:migrate` (`deprecation-and-migration`).
- **Four skills** in agent-skills' anatomy: `/kaizen:setup` (configuration, both plugins declared,
  doctor, next command), `/kaizen:learn` (capture, harvest, prune), `/kaizen:metrics` (DORA approximated,
  learnings reuse, friction, cost per work item), `/kaizen:watch` (a PR followed to "looks ready").
- **Quality gate**: as soon as a session edits code, the turn cannot end while the checks are red
  (`gate.max_blocks` at most).
- **Review before push**: agent-skills' review records itself (its review skill or its `code-reviewer`
  persona, verdict read from what it wrote); an unreviewed push is stopped once, Claude asks, and only
  the user lets it out in Claude Code's own prompt.
- **No secret committed**: about thirty key and token formats, `--no-verify` refused, in every repository.
- **Learnings read back**: one lesson per file in `docs/learnings/`, added to Claude's context when
  `SPEC.md` or `tasks/` are written, or when a file a learning names in `files:` is edited.
- **Cost per work item**: every turn's tokens charged to the branch's Jira key (else the branch), for
  `kaizen cost` and `/kaizen:metrics`.
- **`kaizen` CLI** (Node ≥ 18, no dependency): `status`, `doctor`, `verify`, `gate`, `review`, `secrets`,
  `learnings`, `metrics`, `cost`, `pr`, `install settings`, `init`, `config`, `detect`, `root`.
- **Documentation**: getting started, one guide per skill, concepts, reference, troubleshooting,
  positioning.
