# State and files

Everything Kaizen reads and writes, where it lives, who writes it, and whether it is shared.

> **Where the workflow files live**
>
> | Path | Written by | Where it is decided |
> |---|---|---|
> | `SPEC.md` at the root (or `docs/SPEC.md`, or a file under `spec/`) | `/kaizen:spec` | agent-skills: `/kaizen:spec` writes `SPEC.md` at the root; `/kaizen:build auto` accepts the three. Kaizen reads `SPEC.md` and `docs/SPEC.md` (`scripts/agentskills.mjs`) |
> | `SPEC-<change>.md` at the root (delta spec) | `/kaizen:spec`, when `SPEC.md` exists and the request changes what it describes | agent-skills: one per follow-up change, `Status: implemented` once shipped; `/kaizen:build auto` builds the one not implemented. Kaizen reads its title and `Status:` line: `status` proposes `/kaizen:plan` while no plan comes from it |
> | `spec/capability-map.md`, `spec/SPEC-<module>.md` | `/kaizen:spec`, for a request bundling several capabilities | agent-skills: the capability map and one spec per module. Planning files for Kaizen (learnings brought back, not code to review), not parsed |
> | `tasks/plan.md` | `/kaizen:plan` | agent-skills, fixed; its `Source spec:` line names the spec it was generated from |
> | `tasks/todo.md` | `/kaizen:plan`, checked off by `/kaizen:build` | agent-skills: the default task list, unless `CLAUDE.md`/`AGENTS.md` names an issue tracker — then Kaizen sees no tasks, and `status` does not ask for a plan again |
> | `CONSTRAINTS.md` | `/kaizen:constraints` | agent-skills, fixed, at the root |
> | ADRs: the folder the project already uses (`docs/adr/*.md`…), else `docs/decisions/` | `/kaizen:adr` | agent-skills; Kaizen does not read them |
> | `<docs_root>/learnings/` | `/kaizen:learn` | **configurable**: [`docs_root`](configuration.md#docs_root), `docs` by default |
> | `<docs_root>/metrics/` | nothing automatic: `/kaizen:metrics` answers in the conversation; the folder is the convention for a report you ask to keep | **configurable**: `docs_root` |
> | `.kaizen/config.json` | `/kaizen:setup`, `init`, you | Kaizen, fixed, versioned |
> | `.kaizen/config.local.json` | you | Kaizen, fixed, git-ignored |
> | `.git/kaizen/state/` (and `.git/worktrees/<name>/kaizen/state/`) | Kaizen's hooks and CLI | Kaizen; [`state.dir`](configuration.md#state) moves the shared part; never versioned ([where the state lives](#where-the-state-lives)) |
>
> Only `docs_root` moves anything: agent-skills' files keep their paths, which its commands and skills
> impose, and Kaizen reads them where agent-skills writes them.

![What Kaizen writes in your repo, and who reads it](../media/diagrams/artifacts-map.svg)

## Versioned (shared with the team)

| Path | Written by | Notes |
|---|---|---|
| `<docs>/learnings/<folder>/<slug>.md` | `/kaizen:learn` | one lesson per file, [format](../concepts/learnings.md#the-format); `docs_root` is `docs/` by default |
| `<docs>/metrics/YYYY-MM-DD.md` | Claude, when you ask to keep a `/kaizen:metrics` report | trend reports; a convention, no script writes or reads them |
| `.kaizen/config.json` | `/kaizen:setup`, `init`, you | [configuration](configuration.md) |
| `.kaizen/evals/reviewer/<case>/` | `node $K evals reviewer build-from-repo`, then you (1.7.0) | your project's [reviewer cases](../concepts/metrics.md#the-reviewer-measured-evals-reviewer): `case.json` and `change.diff`, drafts until curated; version them if you want the team to measure against the same cases |
| `.claude/settings.json` (two keys) | `install settings`, with approval | the dojo marketplace, `kaizen@dojo` |
| one line in `CLAUDE.md` or `AGENTS.md` | `/kaizen:setup`, with approval | makes the learnings findable by any agent |

**Read, never written, by Kaizen** — agent-skills' files: `SPEC.md` (or `docs/SPEC.md`), the delta specs
`SPEC-<change>.md`, the Markdown under `spec/`, `tasks/plan.md`, `tasks/todo.md`, `CONSTRAINTS.md`
(`scripts/agentskills.mjs`, tolerant of any shape) — and, since 1.6.0, a spec's `Risk:` line and the
`verify:` lines under criteria, written by you or Claude in agent-skills' own format. `status` reads the
tasks left, `post-edit.mjs` brings learnings back when they are written, `metrics` counts the learnings
they cite, `doctor` checks `CONSTRAINTS.md`'s floor guard.

No file carries a mutable "status": progress is read from git and from the task checkboxes.

## Personal

| Path | Notes |
|---|---|
| `.kaizen/config.local.json` | your overrides, git-ignored by `init` (`docs_root` is not read from it) |

## Local state (under git, never versioned)

### Where the state lives

Since 1.5.0 the state is no longer in the working tree: removing a disposable worktree used to remove the
friction log, the cost ledger and the recorded reviews with it. Three scopes, each file in one of them:

| Scope | Folder (default) | Shared by | Removed with |
|---|---|---|---|
| **shared** | `<git common dir>/kaizen/state/` — `.git/kaizen/state/` of the main clone, even from a linked worktree | every checkout of the repository | the clone |
| **branch** | `<shared>/branches/<branch>-<hash>/` | the checkouts of that branch, one after the other (git checks a branch out once) | the clone |
| **checkout** | `<git dir>/kaizen/state/` — `.git/worktrees/<name>/kaizen/state/` in a linked worktree, `.git/kaizen/state/` in the main clone | the sessions of that checkout | the worktree (`git worktree remove`, `prune`) |

The branch folder's name is the branch with every character outside `A-Z a-z 0-9 . _ -` replaced by `-`,
then 10 hex digits of the SHA-1 of the exact name: safe on Windows, and two branches that differ only by
case never share a folder. A detached HEAD has no branch: its branch files live in the checkout folder.

[`state.dir`](configuration.md#state) or `KAIZEN_STATE_DIR` move the shared and branch scopes (a factory
whose clones are themselves disposable); the checkout scope never moves. `node $K status --json` (`state`)
and `node $K doctor` name the folders in use; `doctor` warns when the shared folder sits inside the
working tree.

**Migration from Kaizen ≤ 1.4.** The first Kaizen command or hook that finds a `.kaizen/state/` in the
working tree moves its files to their scope — the JSONL logs appended to what is already there, the
reviews and push offers split per branch (the newer one wins), the others kept where a newer Kaizen already
wrote them — then removes the folder. Each file is claimed by a rename first, to a name that carries the
time of the claim, so the four Stop hooks running at once never move it twice (a claim is taken over only a
minute after that time: its hook died). A file that cannot be moved is put back and `doctor` says so; a log
already appended is never put back (emptied if it cannot be removed). A file someone committed
(`git add -f`) is left where it is.

Deleting a folder is harmless: Kaizen forgets the work in progress, the reviews recorded (the next push
asks for one) and the cost history. Writes of JSON state are atomic (a temporary file renamed over the
old one).

| File | Scope | Written by | Content | Lifetime |
|---|---|---|---|---|
| `gate.json` | checkout | `post-edit.mjs`, Stop hook | active, session, since, blocks, files edited, last failure | until green, `gate off`, `max_blocks` or `gate.max_age_hours` |
| `quality.json` | branch | Stop hook `quality-gate.mjs` | the gate's last result on the branch: last (`green`, `red`, `unknown` when the budget skipped a check), blocks, tree (the content it checked), head, session, at — read by `kaizen evidence` | replaced |
| `reviews.json` | branch | review hooks | `{ <branch>: { head, tree, verdict, reviewers, depth, model, findings, session, at } }` — `verdict`: `ready`, `concerns`, `blocked`, `unread` (1.7.1: [nothing Kaizen can read](../concepts/gates.md#the-review-before-push)); `findings` (1.7.0): `{ critical, required, optional, nit }` counted from the review, `null` when unread; `launched` (1.7.1): when, for a persona in the background | replaced |
| `review-pending.json` | checkout | PostToolUse on Skill and Agent, Stop hook | the reviews under way: session, source, branch, at; `snapshot` (branch, head, tree, at) once a turn ended with its background work still running; `unread` once its last message gave no verdict; `result` when it ended on another branch; `elsewhere` when the branch changed on the way; `agents`: the personas launched in the background, each with the tree it was launched on, `gone` when nothing runs any more | until the review is over, 6 h at most |
| `push-offers.json` | branch | review hook | `{ <branch>: { head, at } }`: the commit you were asked about | 30 min, used by the next push of that commit |
| `hooks-seen.json` | shared | SessionStart hook | the last time Kaizen's hooks fired in the repository (`doctor`) | replaced |
| `phase.json` | checkout | `contract-gate.mjs --phase` (the commands you type), `post-edit.mjs` (code edited), `contract open`/`close` | per session: the [frozen contract](../concepts/gates.md#the-frozen-contract)'s phase (`open`, `frozen`), by, at; `repo`: opened from a terminal for every session of this checkout | the last 20 sessions |
| `gate-offers.json` | checkout | `contract-gate.mjs`, `weakening-gate.mjs` | the changes you were asked about: session, gate, hash of the result | 30 min, used by the retry of that change |
| `session-edits.json` | checkout | `post-edit.mjs`, `weakening-gate.mjs --stop` | per session: the files edited, and the findings already reported at the end of a turn | the last 20 sessions |
| `session-model.json` | checkout | `model-hooks.mjs --record` (SessionStart, PostModelSwitch) | per session: model, source (`start:…`, `switch:…`), at — read by the `/kaizen:build` warning | the last 20 sessions |
| `learnings-seen.json` | checkout | `post-edit.mjs` | learnings and criteria reminders already brought back: per planning file content, per session; the [risk hint](../concepts/gates.md#risk-tiers) per session and file | kept |
| `criteria.json` | branch | `kaizen criteria --run` | the last run of the [`verify:` commands](../concepts/gates.md#executable-criteria): head, tree (the content they ran on), at, results (`verify`, `status` `pass`/`fail`, exit, seconds) — read by `criteria` and `kaizen evidence` | replaced by the next run |
| `practices.json` | branch | PostToolUse `review-hooks.mjs --evidence` | the practices a `critical` plan asks for, when they ran on the branch: `doubt`, `security` → at, head, source, session — read by `status` | replaced per practice |
| `friction.jsonl` | shared | every gate that stops the work, and what lifts it | at, gate (`push`, `quality`, `secrets`, `state`, `contract`, `weakening`), kind (`refused`, `asked`, `skip_confirm`, `confirm_asked`, `stop_blocked`, `blocked`, `released`, `cleared`, `escalated`, `no_verify`, `review_recorded`, `review_unread` (1.7.1: not counted as a review), `unreadable`, `critical_confirm`, `critical_refused`, `exploration_unreviewed`), reason, branch (every event since 1.5.0), risk (the tier in effect, since 1.6.0), checks, file, contract, kinds, source; since 1.7.0, for the [learning candidates](../concepts/learnings.md#candidates-from-the-friction-learn-suggest): `quality` `blocked`/`released`/`escalated` carry `signature` (10 hex digits of the checks and the first failing line, normalised), `line` and `files` (changed, ≤ 20), `quality.cleared` (the checks green after blocks: `checks`, `blocks`, `signature`), `weakening` stops carry `files`, `push.review_recorded` carries `head`, `findings` and `titles` (the Critical and Required findings' first lines, ≤ 10) | kept |
| `learn-candidates.json` | shared | `node $K learn decide` (1.7.0) | `{ <candidate id>: { outcome (written, dropped), learning, reason, source, symptom, at } }`: the candidates `learn suggest` no longer proposes | kept |
| `inbox/*.md` | shared | the factory, from outside Claude's session (1.7.0) | one defect report per file, written as a user saw it (frontmatter `title`, `problem_type`, `files`, `branch`, `cause`, `severity`, all optional) — read by `learn suggest`, [format](../concepts/learnings.md#the-inbox-what-a-factory-saw) | until the factory removes it |
| `evals/reviewer-<time>.json` | shared | `node $K evals reviewer run` without `--out` (1.7.0) | `kaizen.reviewer-eval/1`: the run's model, effort, Claude Code version, persona hash, results per case, summary | kept |
| `ledger.jsonl` | shared | Stop hook `ledger-hook.mjs` | at, session, item, kind, title, branch, source, usage per model, subagents | kept |
| `ledger-cursor.json` | checkout | Stop hook `ledger-hook.mjs` | byte offset and last message ids per transcript already charged | kept |
| `pr/<owner>-<repo>-<n>.json` | shared | `pr snapshot`, `pr mark` | threads, comments, checks handled, started_at, budget, last head | delete to start over |

Writes to `reviews.json`, `review-pending.json`, `push-offers.json`, `hooks-seen.json`, `phase.json`,
`gate-offers.json`, `session-edits.json`, `quality.json`, `criteria.json`, `practices.json`,
`ledger-cursor.json`, `friction.jsonl` and `ledger.jsonl`, and the inbox (`inbox/`, 1.7.0: written by the
factory, never by Claude) — and the removal or overwrite of a whole state folder (`rm -rf .git/kaizen`, `cp -r … 
.git/kaizen/state/`) — in these folders (`.git/kaizen/state/`, a `state.dir`, `$KAIZEN_STATE_DIR`), and
direct calls of `review-hooks.mjs`, are refused by the PreToolUse hook: only the hooks write them. Reading
them is free, and so is deleting `pr/<n>.json`; `criteria.json` is written by `node $K criteria --run`,
which runs the commands, never by hand. With the Write and Edit tools the path is resolved; for a
Bash command, Kaizen reads what it writes (cd, pushd, subshells, `git -C`, `rm`, `cp`, `mv`, redirections,
interpreters' writes) and tests each path it writes on its own, so a commit message or a grep naming the
files is never refused. The command as written is read first. Then a variable the command sets to a value
made of path characters only (`S=.git/kaizen/state`, `export S=…`, `B=$A/state`, `S="$A"/state`, each
item of a `for d in …` list) is put into the command's text and the command read again, so the reader
follows `cd "$S"`, an absolute `$S`, `"${S%/}/…"` as if written out: `S=.git/kaizen/state; cd "$S" && echo
{} > push-offers.json` is refused, `for f in plugins/kaizen/docs/*.md; do sed -i … $f; done` is free. A
value bash would not parse again (`#`, `;`, `>`, a quote, a glob) is never put in. At most 16 readings and
64 variables; past that, a variable counts when one of its values, dropped ones included, has a `.git`,
`kaizen` or `state` segment (a loop over 17 or more explicit paths under `plugins/kaizen`, or nested
loops whose values make more than 16 combinations with one of them, is then refused). A variable built on
one set from a substitution toward git's folder (`G=$(git rev-parse --git-dir); K="$G/kaizen"`) counts too.
A path still unexpanded counts when its literal folder is a state folder
(`.git/kaizen/state/branches/$K/reviews.json`; `pr/$N.json` is free while N climbs nowhere and is unset or
set to literal values — `N=$(gh pr view …)` is refused), when the word goes through Kaizen's folder (``
`git rev-parse --git-dir`/kaizen/state/… ``) or `KAIZEN_STATE_DIR`, or when it starts with a variable the
command sets from a substitution toward `.git`, `kaizen/state` or `git rev-parse` (`G=$(git rev-parse
--git-common-dir); rm -rf "$G/kaizen"`; not `$(git ls-files plugins/kaizen)`) — a copy of the plugin to
`"$TMPDIR/kaizen"` does not; after a `cd` into git's folder that the reader cannot follow (`cd "$(git
rev-parse --git-dir)"`, unquoted or not, `cd "$G"` with `G=$(git rev-parse --git-dir)`, `cd
~/…/.git/kaizen/state`), the paths that go through `kaizen` count. A substitution followed by Kaizen's
folder (`"$(…)/kaizen/state/…"`, `"$(pwd)/.git/kaizen/…"`, `/./` or `/../` between them, which the reader
drops) and `git rev-parse --git-path kaizen…` are refused on the text, here-document bodies aside unless
the command line has a shell run one (`bash <<'EOF'`, `cat <<EOF | sh`: the text tests only, a path
written out in a body piped to a shell is not seen) — and with them a read such as `ls "$(git rev-parse
--git-dir)/kaizen"`, or a grep or a one-line commit message quoting that very pattern (a here-document
message, or `git commit -F`, is free); `node $K status --json` names the folders. A command naming a state
file with the old `.kaizen/state` path is refused, read or write, as in 1.4 — and since 1.7.0 so is one
naming both `.kaizen/state` and any `inbox/` path (`echo .kaizen/state >> .gitignore && touch src/inbox/a.ts`):
split it in two. Not seen: a command that never
names the folder (`find .git -name reviews.json -exec …`, `find … -delete`, a glob, `git clean -x`), a
target given as an option (`tar -C`, `cp -t`, `--target-directory=`), a variable reassigned between two
`cd`s (`S=.git; cd $S; S=kaizen/state; cd $S`), a script fed to a shell (`echo '…' | bash`, `bash <
<(…)`), a symbolic link to it, a path an interpreter builds
(`os.path.join`) — a guard rail against forgetfulness; the hard stops are on the forge
([freeze policy](../concepts/gates.md#freeze-policy), [forge guide](../guides/forge.md)). Every case
the reviews of 1.5.0 probed is pinned by `tests/review.test.mjs` ("the state protection matrix").

## Outside the repository

| Path | Content |
|---|---|
| Claude Code transcripts (`~/.claude/projects/…`) | read by the Stop hooks: the review agent-skills' skill wrote, the background work it started and its notifications (also read at a `git push` while a background persona is awaited), and the tokens of each turn (main session and `subagents/agent-*.jsonl`); by `model-hooks.mjs --command`: the last answer's model, when none was recorded |

## Environment variables

| Variable | Read by | Role |
|---|---|---|
| `CLAUDE_PLUGIN_ROOT` | skills, hooks | the plugin's folder (set by Claude Code) |
| `KAIZEN_GH` | `pr`, `metrics` | replacement for `gh` (tests) |
| `KAIZEN_CLAUDE` | `evals reviewer run`, `evals/run.mjs` | replacement for `claude` (tests) |
| `KAIZEN_STATE_DIR` | every state reader and writer (`lib.mjs`) | the folder for the shared and branch state of every repository on the machine, one sub-folder per repository; `state.dir` wins over it |
| `KAIZEN_READ_BUDGET_MS` | the Bash gates (`shell.mjs`) | lowers the 3 s reading budget past which a command is blocked; a larger value is ignored (tests) |
