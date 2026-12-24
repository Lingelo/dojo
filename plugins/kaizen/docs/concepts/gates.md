# Gates and hooks

Kaizen's guarantees are **hooks**: Claude Code runs them on its own, whatever the agent intends. None of
them needs a command; only you can let something through, where it says so.

![Kaizen's hooks in a Claude Code session](../media/diagrams/hooks.svg)

Common rules:

- **Inactive outside a Kaizen repository** (no `.kaizen/config.json`), except the secret scan, which
  runs in every git repository: a leaked key costs the same whether Kaizen was initialized or not.
- **Exit 0 allows, exit 2 blocks** with the message on stderr, sent back to Claude.
- **A broken hook never blocks the work**: an internal error lets the command through, with a message.
- **A command too long to read is blocked, not let through** (fail-closed). The four gates that read
  Bash commands (secrets, no weakening, review before push, frozen contract) stop reading a command after
  **3 s** and block it with a message — `the command could not be read within 3 s, so it is blocked
  rather than let through unchecked` — logged as `unreadable` in `friction.jsonl`. Before, a hook killed
  by Claude Code's timeout let the command through unchecked. An ordinary command reads in a few
  milliseconds; only shapes no one writes by hand reach the budget (hundreds of here-documents that never
  close, thousands of nested `"$(` never closed, thousands of nested `(cd …;`). A gate turned off
  (`secrets.scan`, `weakening.enabled`, `review.require_before_push`) or out of its scope blocks nothing.
  The budget bounds the reading of the command, not the analysis of the diff that follows (git, the
  secret and weakening patterns). Split the command, or run it yourself
  ([troubleshooting](../troubleshooting.md#a-command-could-not-be-read-within-3-s)).

## The quality gate

![The quality gate (Stop hook)](../media/diagrams/quality-gate.svg)

As soon as the session edits a code file (`Write`, `Edit`, `MultiEdit`, `NotebookEdit` — not Markdown, not
`.kaizen/`, not agent-skills' planning files), `post-edit.mjs` turns the gate on for **this session**. At
the end of every turn, the Stop hook runs the verification:

- green → the turn ends and the gate turns itself off;
- red → the turn is blocked and the failures' last lines go back to Claude, which keeps working — fixing
  the cause, never skipping or weakening a test;
- red after `gate.max_blocks` (3) attempts → the turn ends anyway and Claude must tell you what is
  still red; the gate turns off.

With [`models.enabled`](../reference/configuration.md#models), from block `models.escalate_after` (2)
on, the report also asks Claude to escalate before the next attempt: a subagent on `models.escalate_to`
(Opus) at `models.escalate_effort` (`high`) — the Agent tool's `model` and `effort` parameters — looks
for the root cause, or you turn on an advisor (`/advisor opus`). A hook cannot change the session's
model, so this is how a Sonnet build or debug gets Opus's help where it is stuck. The first escalation of
a gate is logged as `escalated` (`friction.quality.escalated` in metrics).

The commands are `verify` in `.kaizen/config.json` (or what `node $K detect` finds). Slow suites:
`gate.targeted` runs a command on the files the branch touches only (`{files}`). The checks fit within
`gate.budget_seconds`. A gate older than `gate.max_age_hours` expires. Another session open on the same
repository is never blocked by this one's gate.

When the failure is outside the task (already red on `main`), `node $K gate off` lifts it — Claude must
say why. `"gate": { "enabled": false }` turns it off for the repository.

## The review before push

![The review required before git push](../media/diagrams/push-gate.svg)

The review is agent-skills'. Kaizen records it **without asking the agent to declare anything**:

- `/kaizen:review` loads agent-skills' `code-review-and-quality` skill through the Skill tool: the
  PostToolUse hook leaves a mark, and the Stop hook reads the review Claude wrote, from the message that ends it;
- `/kaizen:ship` launches agent-skills' `code-reviewer` persona: its return is read at once — or, launched in
  the background, from the notification that brings it, for the code it was launched on.

**When the review is over** (1.7.1). The end of a turn is not the end of a review: one that delegated a check
to a background agent ends its turn on "no verdict yet", and the real review comes in the turn the agent's
notification starts. While work the review started still runs (agents, shells), nothing is recorded, and what
is edited meanwhile is unreviewed. Kaizen reads what runs from the session's transcript and from the
`background_tasks` Claude Code gives the Stop hook. An agent that never returns, or a session closed in
between: nothing is ever recorded, and the gate and `evidence` say a review is not over. Stop what will not end
— a server the review left running included —, or run the review again (what is awaited expires after 6 hours,
the only way out for a background persona lost on a Claude Code that does not list `background_tasks`).

Several reviews: a persona launched in the background before another review is still awaited, and the worse
verdict stands for the same code; a review of newer code stands against one of older code. A review that
changes branch on the way approves neither: `unread` on the branch it ends on, still awaited on the one it
started from — unless it started from the default branch, to review the one it checks out.

**The verdict** comes from the text, in English or in French (1.7.1):

| The review says | Recorded |
|---|---|
| a finding in a **Critical** section, or on a `Critical:` line | `blocked` |
| it asks for changes (`Verdict: REQUEST CHANGES`, `Verdict : corrections demandées avant fusion`, "APPROVE, but the total must be fixed"), or gives no verdict Kaizen understands and has a Required finding | `concerns` |
| it approves in words (`Verdict: APPROVE`, `Verdict : approuvé`) | `ready` |
| none of these: no verdict — empty Critical and Required sections are no approval —, a verdict said to be pending, a verdict line it does not understand (`Verdict: see below`), an approval beside a condition or a negation it does not understand (`Approved after corrections`) | `unread` |

`unread` is not an approval: it replaces an older `ready`, the push gate treats it as no review, and
`evidence` is not ready. The next message of that session that states a verdict replaces it; else run
`/kaizen:review` again and end it with `Verdict: APPROVE` or `Verdict: REQUEST CHANGES`.

**The findings** are counted per section — Critical, Required, Optional, Nits, under their English or French
headings (`## Requis`, `## À corriger avant fusion`): top-level list items, bold numbered items
(`**1. Title**`), or a single paragraph. A section that only says there is nothing (`None`, `N/A`, `No issues
found`, `Aucun`, `Rien`, `Néant`, `Sans objet`, `Pas de problème`) is empty, and "aucun point critique" is no
finding. They serve [`evidence`](../reference/cli.md#evidence---json---base-ref)
(`review.findings`) and the [learning candidates](learnings.md#candidates-from-the-friction-learn-suggest)
(a review whose Critical/Required findings the next one no longer has).

**A Required finding holds the evidence, not the push** (1.7.1). `evidence` is not ready while the recorded
review has a Critical or Required finding or asks for changes, whatever its verdict line says; `status` then
names `/kaizen:review` instead of `/kaizen:ship`. The push gate keeps stopping on `blocked` and `unread` only.
To accept a finding knowingly: a person merges at the forge, or a factory decides on exit 3 and `missing`.
Kaizen has no command for it ([known limits](#known-limits)).

Kaizen records the **tree** the review saw
(committed and uncommitted) in the branch's `reviews.json`, under the clone's `.git/` — so a review made in
one worktree still counts once that worktree is gone ([where the state lives](../reference/state-and-files.md#where-the-state-lives)).
It also records the model the hook saw run the review (the persona's `model` parameter, or the session's
last answer for the skill), read back by [`kaizen evidence`](../reference/cli.md#evidence---json---base-ref).

**Headless, in one pass.** The skill's review is recorded when it ends, at the end of a turn: a push in the same turn
comes first and is stopped. In a single `claude -p` pass, review with the `kaizen:code-reviewer` persona
(recorded at once), or split the run into phases ([headless guide](../guides/headless.md)).

**What counts as a push** is a `git` command whose subcommand is `push`, read by the shared Bash reader
(`shell.mjs` `gitPushes`) — never the text of the command:

- read: `git` by path or name (`/usr/bin/git`, `"C:\Program Files\Git\cmd\git.exe"`, `Git.exe`), its
  global options (`-C dir`, `-c k=v`, `--no-pager`), `VAR=… git`, the prefixes `env` (`-u VAR`),
  `sudo` (`-u me`), `command`, `exec`, `nohup`, `nice` (`-n 10`), `time`, `timeout`, `xargs`
  (`-I {}`), the shell keywords (`if … then`, `{ …; }`), subshells `( … )`, command substitutions
  (`$(…)`, backticks, also inside double quotes, sixteen levels deep), `bash -c`/`sh -c` strings,
  `eval`, and a here-document fed to a shell (`bash <<EOF`), read again inside, four levels deep;
  quotes, backslashes and line continuations are read as bash reads them (`git pu''sh`,
  `git \⏎ push` are pushes);
- not a push: a commit message (`-m "… git push …"`, a here-document given to `git commit -F -` or
  inside `-m "$(cat <<'EOF' … EOF)"`, backticks and apostrophes in it included), an `echo`, a `grep`,
  `git log --grep "git push"`, `git stash push`, anything in single quotes;
- published no code, let through: a dry run (`-n`, `--dry-run`), a deletion (`--delete`/`-d`, or
  `origin :a :b` when every refspec deletes), the tags alone (`--tags` with no refspec). A branch next
  to them publishes code (`git push origin main --tags`, `git push origin :old main` are stopped), and
  so does one real push among several (`git push --tags && git push`). Through `xargs`, which adds
  refspecs from its input, only a dry run or `--delete` passes.

Not seen (limits below): a push run by a script (`./release.sh`, `npm run deploy`), a shell alias or
function (`gp`), a git alias (`git p` with `alias.p = push`), a command built at run time
(`eval "$(echo git push)"`, `$CMD`, `env -S "git push"`), a script piped into a shell
(`echo "git push" | sh`), another shell (`pwsh -c`, `cmd //c`), substitutions nested more than sixteen
deep.

At a push (any spelling above, `HEAD:main`…), the PreToolUse hook decides, first match wins:

| Situation | Decision |
|---|---|
| `review.require_before_push: false` | allowed |
| default branch, or no code change on the branch | allowed |
| [risk](#risk-tiers) `exploration`, no review (or an `unread` one), and the branch within `review.max_unreviewed_lines` × `risk.exploration_factor` (400) lines | allowed (logged `exploration_unreviewed`) |
| no review recorded, or the last one `unread` | stopped |
| the reviewed tree cannot be found (history rewritten) | stopped |
| last review `blocked` and nothing changed since | stopped |
| more lines changed since the review than the ceiling — `review.max_unreviewed_lines` (80); × `risk.exploration_factor` at `exploration`; **0** at `critical` | stopped |
| risk `critical`, reviewed, covering HEAD | **Claude Code's prompt asks you**, every push (logged `critical_confirm`; refused in bypass mode, logged `critical_refused`) |
| otherwise | allowed |

**Skipping the review is yours.** The first push of a commit is stopped and Claude asks you, the review
as the first option. If you choose to push without it, Claude pushes again and **Claude Code's own
permission prompt** asks you to confirm — Claude cannot answer it. The offer holds for that commit, for
30 minutes, once. In bypass-permissions mode nothing can ask you: the skip is refused.

Direct writes to Kaizen's state (`reviews.json`, `review-pending.json`, `push-offers.json`,
`hooks-seen.json`, `quality.json`, `criteria.json`, `practices.json`, the friction and cost logs, and for
the gates below `phase.json`, `gate-offers.json`, `session-edits.json`),
manual calls of `review-hooks.mjs`, `contract-gate.mjs` and `weakening-gate.mjs`, and `contract open`
run by Claude are refused.

## No secret committed

`secret-gate.mjs` scans what a `git commit` run by Claude is about to commit (index, plus what a
`git add` in the same command or `commit -a` brings in) for about thirty key and token formats, and
refuses the commit — and `--no-verify`. False positives: `secrets.ignore` (path globs). Check by hand:
`node $K secrets scan [--staged | --base <ref>]`.

## The agent does not grade its own work

agent-skills makes the spec's **success criteria**, the tasks' **acceptance criteria** and
`CONSTRAINTS.md` the agent's working contract, and asks it never to lower the bar
(`constraint-driven-development`: "the only thing standing between it and main is a test suite the agent
also wrote"). Instructions are not enough when a long build or a CI repair meets a red check: the cheapest
road to green is to change the goal or the check. Two hooks make that road visible and put you on it:

- the **frozen contract** — while building, what the work is graded on does not change without you;
- **no weakening** — a commit or a turn that lowers verification stops and asks.

Both use the review gate's override, so you only learn one: **stopped once**, Claude asks you
(AskUserQuestion, keeping the contract or restoring the checks as the first option); if you choose to go
ahead, Claude retries **the same change** and **Claude Code's own permission prompt** asks you to confirm
— Claude cannot answer it. The offer holds for that change, in that session, for 30 minutes, once. In
bypass-permissions mode nobody can be asked: refused. Every stop is logged (`friction.jsonl`, read by
`/kaizen:metrics`).

### The frozen contract

`contract-gate.mjs`, PreToolUse on `Write`, `Edit`, `MultiEdit` and `Bash`.

**What is frozen.** Reading is always free — agent-skills makes these files the work's contract.

| File | Frozen | Free |
|---|---|---|
| `SPEC.md`, `docs/SPEC.md`, a delta `SPEC-<change>.md`, `spec/**/*.md` | each item of a `Success Criteria` or `Acceptance Criteria` section, its `verify:` line, and the spec's [risk tier](#risk-tiers) (raised or lowered) | every other section, the `Status:` line, adding a criterion, adding a `verify:` line, stating the default tier |
| `tasks/**/*.md` | each item of a task's `**Acceptance criteria:**` block and its `verify:` line | ticking a box (`[ ]` → `[x]`), adding a criterion, a `verify:` line or a task, the rest of the task |
| `CONSTRAINTS.md` | every line, additions included (a new Exceptions row lowers the bar) | the `Measured` section (the ratchet updates it), the `Last reviewed:` line |
| `contract.frozen` globs (yours: acceptance tests, golden files) | the whole file | — |

Removing or rewording a criterion is a change; whitespace, line endings, table padding and the checkbox
state are not. A file that does not exist yet, or has no criteria section yet, has no contract: writing
the first spec is free.

**How an edit is judged.** For `Write`, `Edit` and `MultiEdit`, the hook rebuilds the file as the tool
would leave it and compares the two contracts — never a guess from the text replaced. A `Bash` command
cannot be simulated: one that **writes** an existing contract file is stopped — a redirection (`>`,
`>>`, `>|`), `sed -i`, `perl -i`, `tee`, `mv`, `cp` onto it, `rm`, `truncate`, `dd of=`,
`git checkout` / `git restore` of it (`git -C dir` included), a `node -e` / `python -c` script or one fed
by a here-document (`python3 - <<'EOF'`) that opens it for writing, and the same inside `bash -c "…"`,
`sh <<EOF` or `eval`. A here-document's body is data: `cat <<EOF > notes.md` naming `SPEC.md` in its text
writes `notes.md` only. `cat`, `grep`, `sed -n`, `perl -ne` and copying it elsewhere are reads. To tick a
box, use the Edit tool.

**When it is open.** The contract is frozen unless the session is in the spec or plan phase:

| Event | Contract |
|---|---|
| a session starts, or no command was typed | frozen |
| you type `/kaizen:spec` or `/kaizen:plan` | open for this session |
| you type `/kaizen:constraints` | `CONSTRAINTS.md` open for this session (the spec and the tasks stay frozen) |
| you type a build, test or review command: `/kaizen:build`, `build-fork`, `test`, `code-simplify`, `webperf`, `a11y`, `debug`, `watch`, `learn`, `metrics`, `review`, `security`, `ship` | frozen (and an opening from a terminal is closed too) |
| the session edits a code file (the build started in plain words) | frozen — except after `/kaizen:constraints`, which installs the tools that enforce the bar (scripts, CI, configuration) while it writes `CONSTRAINTS.md` |
| you run `node $K contract open` in a terminal | open for every session, until a session edits code, types a build command, or `contract close` |

`/kaizen:ideate`, `adr`, `doubt`, `migrate` and the skills of Kaizen's own (`setup`, `learn`'s capture…)
leave the phase as it is. Only you can open it: the phase is recorded by a UserPromptExpansion hook,
which fires on commands **you type**, and Claude running `contract open` (however quoted), calling the
state functions from a script, or writing `phase.json` (the checkout's state, or the old
`.kaizen/state/`) is refused by the review gate's state protection. The phase belongs to the checkout:
`contract open` in one worktree never opens another worktree's contract. `node $K contract status` shows what is frozen and whether it is open.

**Kaizen's own configuration is yours too.** Whatever the phase — and even with the contract off — an
edit of `.kaizen/config.json` or `config.local.json` that **loosens a gate** gets the same stop-then-ask:
a gate turned off (`gate.enabled`, `review.require_before_push`, `secrets.scan`, `contract.enabled`,
`weakening.enabled`), `gate.max_blocks`, `timeout_seconds`, `budget_seconds` or `max_age_hours` lowered,
a `gate.targeted` command added or changed, `review.max_unreviewed_lines` raised, a path added to
`secrets.ignore` or `weakening.ignore`, a glob removed from `contract.frozen`, `weakening.tests` or
`weakening.ci`, a check the quality gate runs changed or removed — compared as it runs them, detected
commands included, so `"verify": { "test": "true" }` over a detected `npm test` counts — or a file that
would no longer be valid JSON (an unreadable configuration turns every gate off). Tightening and every
other key are free. A Bash command writing either file, or removing or moving `.kaizen/`, is stopped: it
cannot be checked key by key — use the Edit tool.

**What Claude is told.** The criteria the change removes (`-`) or adds (`+`), and what to do instead:
make the code meet the criterion as written; if it cannot, keep the criterion and tell you why; if the
criterion itself is wrong, ask you. In an autonomous run with nobody to ask, keep the contract and report
the conflict.

### No weakening

`weakening-gate.mjs`, PreToolUse on `Bash` (before `git commit`) and Stop.

Before a `git commit` Claude runs, the hook reads what it is about to record — the index (a deletion
staged in an earlier call included), plus what a `git add` or `git rm` in the same command or `commit -a`
brings in, simulated in a copy of the index (the real one is never touched); `git commit <paths>`
records those paths alone, as git does (only when each path exists — a word that names nothing never
narrows what is read; a `git rm` or `git mv` under those paths is included). Paths are read from the
folder each command runs in — `cd`, `pushd`, subshells, `git -C`, a commit run in another repository —
and looks
for the moves that make a check pass by lowering it. A command that **rewrites** an analysed file and
commits it in the same call (`sed -i … tests/a.test.js && git commit -am wip`) cannot be read before it
runs: it is stopped with a request to commit apart.

| Kind | Detected in | Example |
|---|---|---|
| `test_deleted` | a test file deleted (a move is not a deletion) | `git rm src/cart.test.js` |
| `test_disabled` | skip / only / todo markers added to a test file | `it.skip`, `describe.only`, `xit`, `it.todo`, `{ skip: true }`, `@pytest.mark.skip`, `t.Skip()`, `@Disabled`, `@Ignore`, `[Ignore]`, `#[ignore]`, `markTestSkipped`, `XCTSkip` |
| `tests_removed` | fewer test declarations in a test file | an `it(…)` / `def test_…` / `func Test…` / `@Test` gone |
| `assertions_removed` | fewer assertion lines in a test file that stays | an `expect(…)` / `assert…` / `t.Errorf` deleted or commented out |
| `threshold_lowered` | a coverage minimum lowered or removed, a maximum raised, in a quality configuration | `fail_under = 85` → `80`, `branches: 80` → `75`, `--cov-fail-under`, `--max-warnings 0` → `25` |
| `ci_disabled` | a CI job made non-blocking or off, a CI file deleted | `continue-on-error: true`, `allow_failure: true`, `if: false`, `when: never` |
| `ci_step_removed` | fewer check commands in a CI file | `- run: npm test` removed |
| `failure_ignored` | a check command made unable to fail, in CI, `package.json`, a Makefile or a task runner | `npm test \|\| true` |
| `risk_lowered` | a spec's [risk tier](#risk-tiers) lowered (its header compared before and after), or the tier **in effect** lowered by switching specs: a new active delta spec, a `Status:` flipped, the plan pointing elsewhere | `Risk: critical` → `Risk: routine` |

Test files are recognized by path (`tests/`, `__tests__/`, `*.test.*`, `*.spec.*`, `test_*.py`,
`*_test.go`, `*Test.java`…, not fixtures nor snapshots); CI files are GitHub Actions, GitLab CI,
CircleCI, Azure Pipelines, Jenkins, Bitbucket, Buildkite, Travis and Woodpecker. `weakening.tests` and
`weakening.ci` add your own globs, `weakening.ignore` removes paths.

**False positives are kept down by design.** Every count is **net, per file**: rewriting, renaming or
moving tests and assertions keeps the count and passes; only a net loss speaks. A deleted test file and
an added one with the same name are a move; cases folded into one parametrized test (`it.each`,
`@pytest.mark.parametrize`, `@ParameterizedTest`, `[Theory]`, `t.Run`) are not fewer tests. Check
commands are counted per command, not per line (`npm run lint && npm test` is two). `threshold`,
`minimum` and `break` only count in a coverage configuration (JSON Schema and autoscaler minimums are
product data); `|| true` after a cleanup (`rm -rf coverage || true`) is not a check ignored. Raising a
threshold, removing a skip marker, making a job blocking again are silent: tightening never stops
anything. Comments are not code. The rest:
[False positives of the integrity gates](../troubleshooting.md#false-positives-of-the-integrity-gates).

**At the end of a turn**, the Stop hook runs the same analysis on the **uncommitted** changes of the
files **this session** edited (another session's work, or yours, is not this turn's). A Stop hook
cannot ask you: it blocks once per distinct set of findings, with what to do instead, then lets the turn
end — Claude must say what it weakened. The commit is checked again.

**In CI**, the same analysis on a branch: `node $K weakening scan --base origin/main` (exit 1 on a
finding, `--json` for the details). It is the answer to the first limit below.

### Turning them off, cleanly

| You want | Do |
|---|---|
| change a criterion that turned out wrong | type `/kaizen:spec` (or `plan`), or confirm Claude's change in Claude Code's prompt |
| change the contract from a script or a headless factory | `node $K contract open` before, `contract close` after (from your terminal or the orchestrator, not Claude — [headless guide](../guides/headless.md)) |
| remove a feature with its tests | confirm the commit in Claude Code's prompt — it is logged, never hidden |
| a path the analysis misreads | `weakening.ignore` (path globs) in `.kaizen/config.json` |
| freeze more (acceptance tests, golden files) | `contract.frozen` (path globs) |
| no gate at all | `contract.enabled: false`, `weakening.enabled: false` — `doctor` says so |

Edit `.kaizen/config.json` yourself for these: when Claude makes a change that loosens a gate, it stops
and asks you first (above).

### Freeze policy

The limits below grow with every review of `shell.mjs`, the Bash reader the four gates share, and each new
reading capability buys less: a command written to hide stays hidden. So the reader is **frozen** (since
1.5.0, written down as a policy in 1.7.0):

- **No new reading capability** in `shell.mjs` — no new shell construct, interpreter or indirection
  followed. A gap found in review goes to the list below, not into the reader.
- **Only Critical or Required bugs are fixed there** — a command the reader already claims to read and
  misreads in a way that lets a change through or blocks plain work. A list entry is not a reading
  capability: a new protected file name (the state folders of 1.5.0, the inbox of 1.7.0) is a literal in
  a gate, and may be added.
- **The real protection is on the forge and in the factory**, outside the agent's reach:

| Forge setting | Stops |
|---|---|
| **Branch protection** on the default branch: no direct push, no force push | a push to `main` by any means — a script, an alias, another tool |
| **Required review** (a code owner, or one approval) before the merge | an unreviewed branch merged, whoever pushed it |
| **Required status checks**, with `node $K weakening scan --base origin/main` and `node $K secrets scan --base origin/main` in CI | a weakened test or a secret, however it was committed (a script, `git` inside a tool, `--no-verify`) |
| A factory that refuses a PR without a ready [`kaizen evidence`](../reference/cli.md#evidence---json---base-ref) | a branch pushed outside Claude Code: no review recorded for its HEAD |

The [forge guide](../guides/forge.md) gives each of them ready to copy (GitHub and GitLab). Kaizen's hooks
stay the early, cheap stop that keeps the agent on the method by habit; the forge is the stop for
everything the hooks cannot read.

### Known limits

- **A hook is bypassed by a script in between.** The Bash check reads the command, not what a script it
  runs will do: `python tools/rewrite.py` editing `SPEC.md`, or a generated patch, passes. The commit
  check sees the diff whatever wrote it, but a script can commit with `git` called from inside it. These
  gates protect against **forgetting and drift**, the agent taking the easy road without saying so — not
  against an agent set on getting around them. `weakening scan` in CI and your review of the diff close
  that gap.
- **Heuristics, not semantics.** An assertion made weaker (`toEqual(3)` → `toBeTruthy()`), a test body
  emptied but kept, a `test` script changed to `echo ok`, a threshold moved to a file the analysis does
  not read, pass. Suppression comments (`@ts-ignore`, `eslint-disable`) and stubs are agent-skills' floor
  guard's job (below).
- **The real separation is outside Kaizen.** An agent that can read the criteria and the tests can write
  code to them. Acceptance scenarios it cannot see, run by someone else, are the factory's job around
  Kaizen — Kaizen keeps the agent from changing what it can see.
- **The phase depends on the commands you type.** Whether UserPromptExpansion fires for a slash command
  passed to `claude -p` is not something Kaizen can verify: in a headless run, use `contract open` /
  `close` around the spec phase.
- **A review is read, not understood** (1.7.1). A verdict in words Kaizen does not know is `unread`, never
  `ready`; one written around what it knows can still be misread, and what a review says outside its verdict
  line and its Critical and Required sections is not weighed against an approving verdict. A review whose last message does not
  repeat its verdict ("Done, see above") is `unread`. Severities given only in a table are not counted; a heading such as "Required
  changes from the first pass" counts its items as open findings, and under a Critical heading "None. All of the previous ones are fixed."
  or a heading such as "Critical fixes verified" blocks an approving review. Some approvals are held too: "Ship it"
  or "Looks good to me" alone is `unread`, and so is an approval only quoted (`> APPROVE`). A sentence beside the approval
  that names a requested correction, even one that can wait ("The name should be changed in a follow-up"), or a
  blocked push can read as `concerns`; one that restricts, even to describe the change ("It touches docs only", "All good except two
  nits"), or that names the approval again under a condition ("Nothing is left before this can be merged"), as `unread`. The other way round, an approval stays `ready` beside an objection in words Kaizen does not weigh: "R1
  remains open", "Merge only after R1", or an obligation whose verb it does not know ("The null check must be
  implemented", "The input must be escaped before merge"). A negation without its object under a Critical heading ("No
  security in this code.") is read as "none", not counted. Ask the reviewer to end with `Verdict: APPROVE` alone, what
  must change under Required, what can wait under Optional, and "None" under empty headings. `evidence` may not mention a persona launched in the background after another session's review was
  recorded on the same branch. A
  persona resumed with SendMessage is not recorded: run a new review. A later review may downgrade a
  finding: Kaizen reads what the reviewer wrote. One mark per checkout: a review started by another session
  in the same checkout replaces the one awaited.
- **Accepting a Required finding is not recorded.** Whatever Claude Code could record, the agent could write
  too, so nothing is built: the acceptance is the merge, by a person, or the factory's own rule. Records
  written by 1.7.0 and earlier are not corrected: review again.
- **The push gate reads the command, not what it calls.** A push from a script (`./release.sh`,
  `npm run deploy`), a shell alias or function, a git alias (`git p`), a command assembled at run
  time (`$CMD`, `eval "$(…)"`, `echo "git push" | sh`), PowerShell or `cmd` (`pwsh -c`, `cmd //c`), or
  substitutions nested more than sixteen deep is not seen. Same stance as above: it stops the
  agent pushing without a review by habit, not an agent hiding its push; a branch protection rule
  requiring a review on the forge is the hard stop.
- **The command reader is not a shell.** It reads quotes (inside double quotes a backslash only escapes
  `$`, `` ` ``, `"`, `\`, as in bash; `$'…'`), command substitutions (`$(…)`, backticks, also inside
  double quotes, sixteen deep; nothing runs in single quotes; after a `$(` — or a backtick — that never
  closes, the later ones of that kind are read as data, the simple commands around them still are),
  here-documents (also inside `"$(…)"`, whose `cat <<'EOF'` body is the value `-c`/`-e` code is read
  from) and here-strings, comments, line continuations (`\` at the end of a line, inside a word too),
  `case … in a) … esac` (a pattern's `)` closes no substitution),
  `if … then`, `{ …; }`, subshells, `bash -c`, `eval`, `sudo`, `timeout`, and the folder each command
  runs in (`cd`, `pushd`/`popd` until the end of their subshell, `git -C`); a here-document with no
  closing line is read as commands (closed, not open), and so is a commit message whose odd `"` the
  reader cannot pair — the contract gate may then stop a command that only quotes a contract path. It does not see a here-document piped into an
  interpreter (`cat <<EOF | python3`), Node reached through `$NODE` or `npx node`, nor what a patch
  (`git apply`) changes. An inline script that writes any file and merely names a contract file is
  stopped (a false positive: use the Edit tool).
- **The command reader's other gaps** (found in review, accepted: each needs a command written to
  hide):
  - substitutions nested more than sixteen deep are not read at all — the command passes, it is not
    stopped as unreadable;
  - `case` and `esac` are recognized after `;`, `&`, `|`, `(` (not an array's `=(`) or a newline only:
    in `"$(if x; then case $a in a) …; esac; fi)"`, the pattern's `)` still closes the substitution, and
    the commands of that branch are read as text. A word taken for a `case` that no `esac` closes
    (`[[ x =~ (case) ]]`) makes the reader read the command again without following cases, as 1.4.0
    did — and for the rest of that command: one such word turns the `case` reading off. The commands it
    reads less than 1.4.0 found are commands bash refuses as syntax errors (random differential test);
  - an internal error still lets the command through (a broken gate never blocks the work): only the
    reading budget fails closed;
  - a here-document's delimiter is compared as bash does for `<<EOF` (a line continuation joins two
    lines first: `EO\⏎F` ends it) and `<<'EOF'`, but a delimiter quoted in part (`<<E"O"F`, `<<E\OF`)
    is read as written;
  - a command's name is compared as written, git's excepted: on a case-insensitive file system (macOS,
    Windows) `RM SPEC.md` or `SED -i …` runs `rm` or `sed`, and the contract gate does not see it (`Git`
    and `GIT.exe` are read as git);
  - reading is bounded, not linear everywhere: hundreds of here-documents with no closing line,
    thousands of nested `"$(` never closed, or thousands of nested subshells each with a `cd`, take
    seconds to read. Past the 3 s budget the command is blocked (fail-closed, see the common rules
    above); a very long generated command on a slow machine could reach the budget too — a false stop,
    not a gap. The regexes run on the command's words are linear (a regex cannot be stopped by the
    budget); those run on the diff afterwards are bounded by the hook's timeout only.
- **The first filters are text.** Each Bash gate first looks, in linear time, for the words its reader
  needs (`git` and `commit`, `git` and `push`, a writing command or a redirection), on the command
  flattened as the reader reads it — quotes, `$`, backslashes and line continuations dropped, `git` in any
  case — so the filter is never stricter than the reader. What the reader does not see (above), the
  filter does not either.
- **The end-of-turn check sees the files edited with Write/Edit.** A file changed by a Bash command is
  not in the session's list: only the commit check (and CI) sees it.
- **A parametrized refactor hides a loss.** When a file gains a parametrization, its counts are not
  compared: dropping another test in the same commit passes. A refactor into a plain loop is not
  recognized and asks (a false positive, below).
- **Two sessions at once.** The offers (`gate-offers.json`) are read and written without a lock: two
  sessions stopped at the same instant can lose one's offer (one more stop) or keep a spent one (one more
  Claude Code prompt) — never a change let through without you.
- **Windows.** Paths are compared as the repository's; a Git Bash path such as `/c/repo/SPEC.md` is not
  recognized as one: a relative path or the Edit tool is.

agent-skills' **floor guard** (from `/kaizen:constraints`) is the complement for the other ways a bar
gets lowered — skipped or deleted tests, silenced checkers, stubs, thresholds edited down in
`CONSTRAINTS.md`. It lives in your repository (pre-commit and CI) and runs for everyone, human or agent;
Kaizen's gates run on what Claude does, in every Kaizen repository, with nothing to install, and add CI
configurations and coverage settings. `kaizen doctor` reports whether each is wired.

## Risk tiers

The same ceremony for a three-line fix and for a payment flow taxes the first and under-protects the
second. Anthropic's *The path to an AI-native SDLC* (December 2026) ties the human reading to the risk:
**exploration** → read the result; **routine** → read the test results and the remarks; **critical** →
read every step, from the spec to production. Kaizen gives that dial to the spec (1.6.0):

```markdown
# Spec Delta: Card payments

Status: active
Risk: critical
```

The tier is read from the header of the **spec in effect** — the active delta spec the plan names
(`Source spec:`), else the only active delta spec, else `SPEC.md` / `docs/SPEC.md` — before its first `## `
section, like `Status:` (`**Risk:** critical` and a YAML frontmatter's `risk: critical` work too). A delta
spec states its own tier: nothing is inherited from `SPEC.md`. No line: [`risk.default`](../reference/configuration.md#risk)
(`routine`). A value that is no tier (`Risk: high`) is applied as `critical` by the gates (fail closed),
reported as `risk: null` by `evidence` (never ready) and warned about by `status`.

| Tier | For | Push gate | `evidence.ready` | `status` |
|---|---|---|---|---|
| `exploration` | a prototype, a throwaway script | no review required while the branch's unreviewed lines stay within `review.max_unreviewed_lines` × `risk.exploration_factor` (80 × 5 = 400); beyond, as `routine` | unchanged: a review covering HEAD — an unreviewed exploration branch can be pushed, it is never "ready" | says so |
| `routine` | the everyday change | as before | as before | as before |
| `critical` | payment, authentication, credentials, personal data | a review covering HEAD **exactly** (0 lines since), and Claude Code's prompt asks you to confirm **every** push, reviewed or not — refused in bypass mode | also every success criterion has a [`verify`](#executable-criteria) that passed on HEAD's content (and the spec has at least one) | `/kaizen:doubt` on the plan and `/kaizen:security` first, until each has run on the branch |

**No tier loosens a safety gate**: the secret scan, no-weakening, the frozen contract and the quality
gate run the same at every tier. Only the review's ceiling and the person's confirmation move.

**Changing the tier while building is changing the contract.** The tier is part of the spec's frozen
contract: raised or lowered while frozen, stopped once, then your call in Claude Code's prompt (stating the
default tier is no change). **Lowering it is also a weakening** (`risk_lowered`): at the commit, at the end
of the turn, and in `kaizen weakening scan` — a lower line, the line removed while the default is lower, or
a lower one added to an existing spec.

**Hints, never a silent reclassification.** [`risk.hints`](../reference/configuration.md#risk) are path
patterns (authentication, passwords and secrets, cryptography and keys, payment, personal data). When the
tier is not `critical` and the branch changes a matching file, `status` warns (`risk.hints` in its JSON)
and the post-edit hook reminds Claude once per session and file: if the change handles one of these, the
spec's author raises the tier (a contract change: you decide).

**What was done, recorded.** The doubt skill (`/kaizen:doubt` → `doubt-driven-development`) and the
security skill (`/kaizen:security` → `security-and-hardening`) or the `kaizen:security-auditor` persona are
recorded per branch when they run (`practices.json`, by the PostToolUse hook that records the review) —
what ran, never what Claude says it did. At `critical`, `status` puts the missing ones first in `next`.

**Headless.** At `critical` nobody answers Claude Code's prompt in `claude -p`: the push is denied. That is
the point — route the permission prompt to a person (`--permission-prompt-tool`), or the person pushes the
reviewed branch ([headless guide](../guides/headless.md)).

## Executable criteria

A success criterion that a command can check carries that command, on its own line right under it,
indented, not a list item:

```markdown
## Success Criteria
- A refund restores the stock
  verify: `npm test -- refund.test.js`
- The receipt reads well on a phone
```

The same under a task's `**Acceptance criteria:**` (`- [ ] …` then `  verify: \`…\``). The command sits
between single backticks (so it cannot hold one). agent-skills reads the line as the criterion's
continuation; Kaizen's reader takes it out of the criterion's text.

- **`node $K criteria [--json] [--run]`** lists the spec in effect's success criteria and the acceptance
  criteria of `tasks/todo.md`, each with an id (`c` + 8 hex digits of its text's SHA-1: stable when
  criteria move), its `verify` and its status: `no_verify`, `not_run`, `pass`, `fail`. `--run` runs every
  `verify` from the repository root, one after the other, each within `gate.timeout_seconds` (its process
  tree killed beyond), and records the results with the content they ran on (`criteria.json`, the branch's
  state, protected like the reviews). Exit 1 when one failed.
- **[`kaizen evidence`](../reference/cli.md#evidence---json---base-ref)** reports the spec's criteria from
  the last recorded run — `not_run` when the `verify` changed since or the content is not HEAD's (any line
  changed, as for the review). It never runs a command itself. At `critical`, `ready` needs every one in
  `pass`.
- **The frozen contract covers the command**: removing or changing a `verify` line while building is a
  contract change; adding one is free (it raises the bar).
- **When the spec or the plan is written**, the post-edit hook lists the criteria without `verify` in
  Claude's context, once per version of the file — "required for evidence.ready" at `critical`.

No hook runs a criterion: running commands written in the repository is a decision (`--run`), made with
the same trust as running its test suite.

## The model hooks

Around [`models`](../reference/configuration.md#models), advice rather than a gate on the work:

- `model-hooks.mjs --record` (SessionStart, PostModelSwitch) keeps the session's model in
  `session-model.json` (the checkout's state);
- `model-hooks.mjs --command` (UserPromptExpansion, on `/kaizen:build` and `/kaizen:build-fork` as you
  type them) warns when the build starts on another model than `models.build` — the build goes on — and
  refuses `/kaizen:build-fork` while `models.build_fork` is off, or for `auto`: its only exit 2, before
  anything runs, with the reason shown to you.

What they can and cannot see of the model: [Models per phase](the-loop.md#models-per-phase).

## Doctor

`node $K doctor` (run first by `/kaizen:setup`) says whether the guard rails are actually on:

| Check | ⚠ when |
|---|---|
| `config` | no `.kaizen/config.json`: every gate but the secret scan is off |
| `plugin_declared` | `.claude/settings.json` does not declare `kaizen@dojo` and its marketplace: clones run without Kaizen |
| `agent_skills` | `agent-skills@dojo` is enabled too: Kaizen embeds it, so its skills load twice — disable it |
| `floor_guard` | `CONSTRAINTS.md` exists but its floor guard runs from no hook nor CI |
| `contract` | `hooks.json` does not register `contract-gate.mjs` (PreToolUse, and `--phase` on UserPromptExpansion); `·` when `contract.enabled: false`. Otherwise lists what is frozen |
| `weakening` | `hooks.json` does not register `weakening-gate.mjs` (PreToolUse on Bash, and `--stop` on Stop); `·` when `weakening.enabled: false` |
| `hooks` | in a skill, no Kaizen hook has fired in this repo: every gate is off in this session |
| `verify` | no verification command: the quality gate has nothing to run |
| `state` | files are left in the old `.kaizen/state/` (a migration did not finish), or a custom shared folder sits inside the working tree outside `.git/`. Otherwise lists the shared, branch and checkout folders |
| `review`, `pushed` | the branch, or what was already pushed, has no recorded review |

Each line carries its fix. `--strict` exits 1 on any ⚠.
