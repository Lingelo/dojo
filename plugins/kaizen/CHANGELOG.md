# Changelog

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). Versions: [SemVer](https://semver.org/).

## [1.7.1] - 2026-12-24

A review that asks for changes no longer passes for `ready`, and one Kaizen cannot read never does.
`kaizen.evidence/1` keeps its keys and exit codes.

**Verdicts recorded by 1.7.0 and earlier may be wrong** in three cases: the review was written in French, it
waited for a background agent, or the `code-reviewer` persona ran in the background. They read `ready` with no
finding, whatever the review asked. They are not corrected: run `/kaizen:review` again on the branches that rely
on one.

### Fixed
- **The review is recorded from the message that ends it** ([gates](docs/concepts/gates.md#the-review-before-push)).
  1.7.0 read the first end of turn: a review waiting for a background agent was recorded from "no verdict
  yet", and the real one never read. While work the review started still runs (agents, shells), nothing is
  recorded; what is edited meanwhile is unreviewed.
- **The persona launched in the background** was recorded from its launch notice. Its review is now read from
  its notification, for the code it was launched on.
- **French reviews are read like the English ones**: verdicts (`corrections demandées`, `une correction requise`,
  `approuvé`…), headings (`## Requis`, `## À corriger avant fusion`), and in both languages bold numbered items
  and a single paragraph as findings. "Aucun point critique" is not a finding.
- **`ready` takes an approval understood as a whole**: new verdict **`unread`** for a text with no verdict —
  empty Critical and Required sections no longer approve —, one Kaizen does not understand ("I cannot approve" is read, "see below" is not), or an approval beside a condition or
  a negation it does not know. An approval that is quoted, limited ("the first commit only") or followed by something
  that must change or blocks is not `ready` either. The push gate treats `unread` as no review, `evidence` is not ready, and both say what
  to do. `REQUEST_CHANGES`, "Approve, subject to…" and headings such as `Major` or `À traiter` are read.

### Changed
- **A Required finding, or a review that asks for changes, makes `evidence` not ready** (exit 3), with a line in
  `missing`; so does a review still under way. Before, only a Critical finding did. The push gate is
  unchanged for them. `status` names `/kaizen:review` instead of `/kaizen:ship`. There is no command to accept a
  finding: a person does by merging, a factory by its own rule ([limits](docs/concepts/gates.md#known-limits)).
- A review skill loaded inside a subagent no longer marks the main session's turn as a review.
- `friction.jsonl`: new kind `push.review_unread`, not counted among the reviews; new push stop reason
  `unread_review`.

## [1.7.0] - 2026-12-22

The loop learns from where it hurt, the reviewer is measured, and the hard stops are written down where
they hold: on the forge. `kaizen.evidence/1` fills the last two fields 1.5.0 left empty —
`review.findings` and `learnings.candidates` — same keys, same exit codes.

### Added
- **Learning candidates** ([learnings](docs/concepts/learnings.md#candidates-from-the-friction-learn-suggest)):
  **`kaizen learn suggest [--json] [--since 90d]`** (`kaizen.learn-suggest/1`) reads the friction log and
  proposes candidates — never a learning written: the quality gate blocked twice or more on the same
  failure (a signature of the checks and the first failing line, normalised) or escalated; Claude stopped
  by the frozen contract (per branch and file) or by no-weakening (per branch and kind); a review whose
  Critical/Required findings the next review of the branch no longer had. Each with a symptom, a supposed
  cause, the evidence (events, the branch's commits), the files, a `problem_type` and whether it was
  resolved. **`kaizen learn decide <id…> --outcome written --learning <path> | dropped --reason "…"`**
  closes them (`learn-candidates.json`, shared state).
- **The inbox** ([format](docs/concepts/learnings.md#the-inbox-what-a-factory-saw)): a factory drops its
  defect reports, written as a user saw them, in `<shared state>/inbox/*.md` (`status --json` →
  `state.inbox`). A report that reads like a test scenario (`Scenario:`, `Given`/`When`/`Then`) is skipped
  and said so. Claude cannot write it (protected like the other state folders).
- **`/kaizen:learn harvest` starts from the candidates**: a person chooses; headless with the gates
  pre-approved (`mode:auto`), only those that pass the durability test are written, and why the others
  were dropped is said and recorded.
- **`status` proposes `/kaizen:learn`** while candidates wait (after the work's own next step); `status
  --json` gains `learn: { candidates }` and `state.inbox`.
- **The reviewer, measured** ([metrics](docs/concepts/metrics.md#the-reviewer-measured-evals-reviewer)):
  **`kaizen evals reviewer list | run | compare | build-from-repo`**. `run` launches the
  `kaizen:code-reviewer` persona in `claude -p` (read-only tools) on cases whose answer is known — diffs
  that bring back a real past bug, and clean diffs — and reports recall, noise, false-positive rate and
  cost (`kaizen.reviewer-eval/1`, with the model, effort, Claude Code version and persona hash), `--repeat`,
  an optional `--judge`, `--repo` to give it the repository. `compare` lists regressions (exit 1).
  `build-from-repo` drafts a project's own cases from its `fix:`/`revert` commits, bug-track learnings
  and clean changes into `.kaizen/evals/reviewer/`. Nine cases ship, from dojo's history (six bugs, three
  clean changes); the first run (Opus 5.5) found 5 of 6, with 2.7 Critical/Required findings per clean
  change. Real model calls: never in CI.
- **The forge guide** ([guides/forge.md](docs/guides/forge.md)): branch protection and required review
  (GitHub, GitLab), `weakening scan` and `secrets scan` jobs ready to copy for **GitHub Actions and GitLab
  CI** (full history, Kaizen pinned to a commit), the evidence as a commit status posted by the factory —
  and why a hosted CI clone cannot compute it —, `CODEOWNERS` for critical paths and the gates' own files.
- **`metrics.cost_per_change`** ([metrics](docs/concepts/metrics.md#cost-per-merged-change-cost_per_change)):
  each change merged in the window matched to its work item (Jira key of the subject, the merge's branch,
  else the GitHub PR's head branch for a squash merge), with median, p90, per kind, the top five and the
  share left unmatched.
- **`metrics.waits`** ([metrics](docs/concepts/metrics.md#waiting-times-waits)): PR opened → first review
  by another account, last review → merge, GitHub Actions queue (created → started) — from GitHub, else
  `null` with the reason.
- **`evidence.review.findings`**: the Critical and Required findings of the recorded review (`null` for a
  review recorded before 1.7.0); **`evidence.learnings.candidates`**: the branch's candidates not decided.

### Changed
- **The freeze policy is written down** ([gates](docs/concepts/gates.md#freeze-policy)), atop the known
  limits: no new reading capability in `shell.mjs`, only Critical/Required bugs fixed there (a protected
  file name is a literal, not a capability); the real protection is on the forge and in the factory.
- The review hooks count the findings per section (`reviews.json` `findings`); friction events carry what
  the candidates need: `quality` blocks their `signature`, `line` and changed `files`, a new
  `quality.cleared` when the checks turn green after blocks, `weakening` stops their `files`,
  `push.review_recorded` its `head`, `findings` and the serious findings' titles.

### Fixed
- **A French review was read as blocking.** `Critical: Aucun.` (or a Critical section saying `Aucun`,
  `Rien`, `Néant`, `Sans objet`, `Pas de problème`) counted as a Critical finding: the review was recorded
  `blocked` and the push stopped. Found by the reviewer evaluation's first run.
- **A numbered Critical list did not block.** `### Critical Issues` followed by `1. …` was read as no
  Critical finding (only `-`/`*` bullets counted): the branch was recorded `ready`. The verdict now also
  follows the findings' reader — one reader for both. A none-word followed by an explanation
  (`None — nothing blocks the merge.`) still counts as a finding: fail-closed, on purpose.

### Upgrade
- Nothing to do. Friction logged before 1.7.0 has no failure signature: its quality candidates are grouped
  by checks and marked `confidence: low`; reviews recorded before have `findings: null`.

## [1.6.0] - 2026-12-22

The rigour follows the risk, and the criteria carry their proof. A spec declares how much the gates ask
(`Risk: exploration | routine | critical`, after Anthropic's *The path to an AI-native SDLC*, December
2026), and a success criterion can name the command that proves it. `kaizen.evidence/1` fills the
`risk` and `criteria` fields 1.5.0 left empty — same keys, same exit codes.

### Added
- **Risk tiers** ([gates](docs/concepts/gates.md#risk-tiers), [`risk`](docs/reference/configuration.md#risk)):
  a `Risk:` line in the spec's header (`**Risk:**`, a frontmatter's `risk:`), read from the spec in effect
  — no inheritance from `SPEC.md` to a delta — else `risk.default` (`routine`). `exploration`: an
  unreviewed branch is pushed while it stays within `review.max_unreviewed_lines × risk.exploration_factor`
  (80 × 5); `evidence.ready` still needs the review. `routine`: unchanged. `critical`: the review must
  cover HEAD exactly, every push asks the person even reviewed (refused in bypass mode: a headless run
  stops at the reviewed branch), `evidence.ready` needs every success criterion proven by a passing
  `verify`, and `status` puts `/kaizen:doubt` and `/kaizen:security` first until each ran on the branch
  (`practices.json`, recorded by the hook that records the review). A value that is no tier is applied as
  `critical` (`evidence`: `risk: null`, not ready). No tier loosens the secret gate, the frozen contract,
  no-weakening or the quality gate.
- **Risk hints**: `risk.hints` (authentication, secrets, cryptography, payment, personal data) — below
  `critical`, `status` warns about matching files and the post-edit hook reminds Claude once per session
  and file. Never a silent reclassification.
- **Executable criteria** ([gates](docs/concepts/gates.md#executable-criteria)): `` verify: `<command>` ``
  on an indented line under a success criterion of the spec or an acceptance criterion of `tasks/`, plain
  text to agent-skills. **`kaizen criteria [--json] [--run]`** ([cli](docs/reference/cli.md#criteria---json---run),
  `kaizen.criteria/1`): each criterion with a stable id and its status on HEAD (`pass`, `fail`, `not_run`,
  `no_verify`); `--run` runs the commands, each bounded by `gate.timeout_seconds` (process tree killed),
  and records the results with the tree they ran on (`criteria.json`, per branch, protected state).
  `evidence` fills `criteria` (the spec's) and `spec.criteria_with_verify`, and never runs a command.
- **Reminder at plan writing**: writing a spec, `tasks/plan.md` or `tasks/todo.md` brings back the
  criteria still without a `verify` command (required at `critical`), once per content.
- **`metrics.by_risk`** ([metrics](docs/concepts/metrics.md#per-risk-tier-by_risk)): throughput, rework,
  change failure rate and friction per tier (`unknown` when no spec declares one, `null` rates when there
  is nothing to divide). `friction.push` gains `critical_confirm`, `critical_refused` (bypass mode) and
  `exploration_unreviewed`.
- **Friction events carry the tier** in effect when they were logged (`risk`).

### Changed
- **The frozen contract covers the tier and the `verify` lines**: changing a spec's tier, or removing or
  changing a criterion's command, while building is stopped once then your call; adding one is free.
- **No-weakening: `risk_lowered`** — a commit that lowers a spec's tier (its header before and after) or
  the tier in effect (a new active delta spec, a `Status:` flipped), at the commit, at the end of the
  turn and in `weakening scan`.
- **Configuration loosening**: lowering `risk.default`, raising `risk.exploration_factor` or dropping a
  `risk.hints` entry is stopped like any other loosening.
- `status --json` (`kaizen.status/1`) gains `risk` (tier, declared, invalid, spec, unreviewed ceiling,
  hinted files, practices recorded); new keys only.

### Fixed
- The changelog carried a stray block: the former `[Unreleased]` entry (the factory page, already listed
  under 1.5.0) fused onto a duplicate `[1.4.1]` heading. Removed; nothing it said is lost.

### Upgrade
- Nothing to do: without a `Risk:` line every spec is `routine` — 1.5.0's gates — and a criterion without
  `verify` stays a plain criterion. Friction logged before 1.6.0 counts as `unknown` in `by_risk`.

## [1.5.0] - 2026-12-22

Kaizen driven by a software factory: its state survives the disposable worktrees a factory makes, and a
factory can ask it one question — does this branch look ready? — and get one JSON back. Kaizen still
stops at a PR that looks ready: no orchestration, no hidden scenario, no merge decision.

### Added
- **`kaizen evidence [--json] [--base <ref>]`** — the branch's evidence in the `kaizen.evidence/1`
  contract ([cli](docs/reference/cli.md#evidence---json---base-ref)): the spec in effect and its criteria
  count, the review (recorded, covers HEAD, sha, date, model), the quality gate's last result, the
  weakening findings against the base, the branch's friction by kind, its cost per model, the learnings
  cited. `ready` is true only when the review covers HEAD — not one line since, a binary change, an empty
  file or a file deleted since included (and, at `risk: critical`, every criterion has a passing `verify`);
  `missing` says why not. Exit 0 ready, **3** not ready, 2 on a mistyped option or a `--base` that is empty
  or names no commit. What Kaizen does not know is
  `null`, never a guess: `risk`, `criteria` and `learnings.candidates` stay `null`/empty in 1.5.0,
  `review.findings` is `null` (the count is not recorded).
- **`status --json` is a contract** (`schema: "kaizen.status/1"`): the next command and its reasons for an
  orchestrator, plus `state` — the three state folders.
- **[Headless guide](docs/guides/headless.md)** — `claude -p` per phase or in one pass, the sentence that
  pre-approves the spec and plan gates, `contract open`/`close` around the spec phase, the review then the
  push by Claude (the persona in a single pass: the skill's review is only recorded when the turn ends),
  `evidence` checked before the PR, the cost, a minimal orchestrator script.
  [Kaizen inside a software factory](docs/concepts/factory.md) gains the rule that the orchestrator never
  goes around the generator (it pushes nothing, writes no code) and the evidence step before the PR.
- **The review records its model**: the persona's `model` parameter, or the model of the session's last
  answer for the skill (`reviews.json` `model`, read by `evidence`).
- **The quality gate records its last result** (`quality.json`: `green`, `red` or `unknown` when the
  budget skipped a check, with its blocks and the tree it checked), read by `evidence` only when it ran on
  HEAD's content — `unknown` once commits came after it.
- **`doctor` `state` check**: the three folders, files an older Kaizen left behind, a shared folder inside
  the working tree.
- **`state.dir`** (configuration) and **`KAIZEN_STATE_DIR`** (environment, one sub-folder per repository):
  a state folder that outlives fresh clones. Changing `state.dir` is a loosening: Claude is stopped once.
- **Gates: "The command reader is frozen; the hard stops are on the forge"** — branch protection,
  required review and status checks (`weakening scan`, `secrets scan` in CI), a factory that refuses a PR
  without a ready evidence. Also: an entry per new situation in Troubleshooting.
- **Docs: [Kaizen inside a software factory](docs/concepts/factory.md)** — where Kaizen stops when agents
  run unattended behind one lead: the roles and what each may see, hidden scenarios, a separate
  evaluator, the merge rule (score up, no regression), how to build it (including why a deny rule needs
  `Read(//…)` for an absolute path — `Read(/…)` is not one — and why it is only a first layer), its limits and
  its sources. New diagram `docs/media/diagrams/factory.svg`, generated by `docs/media/source/diagrams.mjs`.
  Linked from the docs index, the README and Positioning's Limits.

### Changed
- **The state moved under git** ([where it lives](docs/reference/state-and-files.md#where-the-state-lives)),
  in three scopes: **shared** by every worktree of the clone (`<git common dir>/kaizen/state/`: friction,
  cost ledger, hooks heartbeat, PR follow-up), **per branch** (`…/branches/<branch key>/`: reviews, push
  offers, quality result) and **per checkout** (`<worktree git dir>/kaizen/state/`: gate, phase, offers,
  session edits and model, learnings seen). Removing a worktree no longer loses its friction or cost, a
  review follows its branch from one worktree to another, and a contract opened in one worktree never
  opens another's. Outside git, the old `.kaizen/state/` is kept.
- **Friction events carry their branch**, so one branch's friction can be read from the shared log.
- **`init` no longer creates `.kaizen/state/`**: the state folders are made on first write.
- The review gate's state protection covers the new folders, a custom `state.dir` and
  `$KAIZEN_STATE_DIR`, the files `evidence` reports (`quality.json`, the friction and cost logs, the
  ledger's cursor) and whole folders (`rm -rf .git/kaizen`). In them it reads what a Bash command
  **writes** (the shell reader's paths, each tested on its own, variables and substitutions included)
  rather than the words it contains: a commit message or a grep naming the files is never refused, reading
  them is free (but `ls "$(git rev-parse --git-dir)/kaizen"`). The old `.kaizen/state/` keeps 1.4's test.
  Every case probed by the reviews of this release is pinned by a test matrix (refused / free).
- `KAIZEN_STATE_DIR` without an `origin`: the sub-folder is the clone's name plus a hash of its place, so
  two repositories named alike never share one. A relative `state.dir` in a bare clone starts from the
  bare clone, never from the worktree.

### Upgrade
- **Automatic, nothing lost.** The first Kaizen command or hook that finds a `.kaizen/state/` moves each
  file to its scope: logs appended, `reviews.json`/`push-offers.json` split per branch (the newer entry
  wins), the rest moved unless the target exists. Concurrent hooks claim each file by renaming it to a
  name dated by the claim (not by the file, which keeps its old mtime), so nothing is appended twice; a
  file that cannot be moved is put back and reported by `doctor` (`state`); a file someone committed is
  left alone.
  The folder is removed once empty. Kaizen ≤ 1.4 sessions still running keep writing to the old folder
  until they are restarted.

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
