# Troubleshooting

First reflex: **`/kaizen:setup check`** — a read-only health check of every guard rail
([Doctor](concepts/gates.md#doctor)) and the next command to run. From a terminal: `node $K doctor` and
`node $K status`.

## The quality gate blocks the end of the turn

**Symptom**: at the end of a turn, Claude receives `[kaizen] Quality gate (1/3): the work in progress is
not green` and keeps working.

This is intended: a turn that edited code is not finished while tests, lint or type checks are red. But:

| Situation | What to do |
|---|---|
| The failure does not come from the work in progress (already red on `main`) | Claude runs `node $K gate off` and tells you why; then fix `verify` or the default branch |
| A detected command is wrong | fix it in `.kaizen/config.json` → `verify` (see `node $K detect`) |
| The checks are too slow for every turn | `gate.targeted` with `{files}` ([configuration](reference/configuration.md#gate)) |
| You do not want a gate in this repository | `"gate": { "enabled": false }` |

The gate never blocks more than `gate.max_blocks` times in a row (3): after that it lets the turn end
and Claude must report what is still red. `[kaizen] Quality gate budget exhausted` means some checks
could not run within `gate.budget_seconds`: run `node $K verify` before pushing. A gate left by an
interrupted session expires after `gate.max_age_hours` and never blocks another session.

## `git push` is stopped: "no review recorded"

That is the push gate: in a Kaizen repository, a branch does not leave without a review or your say.

| Situation | What to do |
|---|---|
| No review yet | `/kaizen:review`, then push |
| "N lines changed since the review" | beyond `review.max_unreviewed_lines`: `/kaizen:review` again |
| "the last review found Critical issues" | fix them, then `/kaizen:review` again |
| "the last review has no verdict Kaizen can read" (verdict `unread`) | the review ended without a verdict Kaizen understands (empty Critical and Required sections are not one): ask for its verdict in the same session, or `/kaizen:review` again, ending with `Verdict: APPROVE` or `Verdict: REQUEST CHANGES`. A review that changed branch on the way is `unread` too: run it from the branch it reviews |
| "a review started at … is not over" | background work the review started still runs (an agent, a shell, a server it left on): wait for it or stop it — its verdict is recorded at the end of the next turn. The session was closed, or the agent never returned: `/kaizen:review` again |
| "risk exploration: N lines on the branch, beyond M" | the exploration branch outgrew its unreviewed ceiling (`max_unreviewed_lines × risk.exploration_factor`): review it, or split the spike |
| "ceiling 0: risk critical, the review covers HEAD exactly" | at `critical` a single line after the review stops the push: review again |
| "risk critical: the person confirms every push" (Claude Code's prompt, every time) | intended: you read and push critical work yourself ([Risk tiers](concepts/gates.md#risk-tiers)). Headless or bypass mode, the push is refused: route the prompt to a person (`--permission-prompt-tool`) or push the reviewed branch yourself. The work is not critical: change the spec's `Risk:` line with `/kaizen:spec` (a contract change) |
| "the reviewed tree cannot be found (history rewritten?)" | the branch was rebased or amended after the review: review again |
| `/kaizen:review` ran but nothing was recorded | the review must be agent-skills' (`/kaizen:review`, or the `kaizen:code-reviewer` persona through `/kaizen:ship`); check `node $K review status`, and that `kaizen doctor` shows `hooks` and `agent_skills` ✔ |
| Headless, one `claude -p` reviews then pushes, and the push is stopped | the skill's review is recorded when the turn ends, after the push: review with the `kaizen:code-reviewer` persona (recorded at once), or push in the next `claude -p` ([headless guide](guides/headless.md)) |
| You want to push without a review (hotfix, throwaway branch) | choose "Push without a review" when Claude asks, then confirm in Claude Code's prompt |
| You do not want this rule | `"review": { "require_before_push": false }` |
| A command that does not push is stopped (it says "push") | only a real `git … push` counts — a commit message, an `echo`, a `grep` or anything in single quotes does not; a `"$(git push)"` or a backticked push inside double quotes does run. If a command with no push is stopped, report it with the command |
| A push went out without the gate | it was not a `git push` the reader can see: a script (`./release.sh`, `npm run …`), a shell alias or function, a git alias (`git p`), a command built at run time (`$CMD`, `echo "git push" \| sh`), PowerShell or `cmd` (`pwsh -c`). Push with `git push` itself, and protect the branch on the forge for a hard stop ([forge guide](guides/forge.md)) — the reader is frozen, it will not learn that construct ([freeze policy](concepts/gates.md#freeze-policy)) |
| A review written in French ("Critical: Aucun." or a Critical section saying "Aucun") was recorded as `blocked` (Kaizen ≤ 1.6) | 1.7.0 reads `Aucun`, `Rien`, `Néant`, `Sans objet`, `Pas de problème` as an empty section; with an older Kaizen, write `None` |
| A review that asked for changes was recorded as `ready` with no finding (Kaizen ≤ 1.7.0) | it was written in French, or it waited for a background agent and Kaizen read the interim message. 1.7.1 reads both; what was recorded before is not corrected: review those branches again |

## `git commit` is refused: "possible secret(s)"

The secret scan found a key or token in the lines about to be committed (`file:line — type`).

- **Real secret**: move it to an environment variable, an untracked `.env` or a secret manager, and
  unstage it. If it was already pushed or shared, **rotate it**: removing it does not revoke it.
- **False positive** (fixture, public key, sample): add the path to `secrets.ignore`, or use an obvious
  placeholder (`example`, `changeme`, `${API_KEY}`).
- **`--no-verify` refused**: run that commit yourself if you mean it.
- Check without committing: `node $K secrets scan` (or `--staged`).

## An edit of the spec, the tasks or `CONSTRAINTS.md` is stopped: "Frozen contract"

The session is building (no `/kaizen:spec` or `/kaizen:plan` typed, or code was edited since) and the
edit removes or rewords a success or acceptance criterion, or changes `CONSTRAINTS.md`
([The frozen contract](concepts/gates.md#the-frozen-contract)).

1. The criterion is right and the code does not meet it: nothing to unblock — that is the gate working.
2. The criterion is wrong: type `/kaizen:spec` (or `/kaizen:plan`), and Claude makes the change; or let
   Claude retry it once and confirm in Claude Code's prompt.
3. A headless run (`claude -p`, a factory): `node $K contract open` from the runner before the spec phase,
   `node $K contract close` after.
4. `node $K contract status` shows what is frozen and whether it is open.

## A commit is stopped, or a turn blocked: "weakens verification"

The diff deletes or disables tests, removes assertions, lowers a threshold or makes CI unable to fail
([No weakening](concepts/gates.md#no-weakening)). Each finding names the file, the line (`(before)`: in
the old version) and the kind. Run `node $K weakening scan` to see the same list.

1. Unintended (the cheap road to green): restore the check and fix the cause.
2. Intended (a feature removed with its tests, a threshold the team lowered): let Claude rerun the same
   commit and confirm in Claude Code's prompt. Bypass-permissions mode cannot ask you: commit it yourself.
3. A false positive that comes back: `weakening.ignore` in `.kaizen/config.json`.

### False positives of the integrity gates

Known, and what to do:

| Situation | Gate | Why | Way out |
|---|---|---|---|
| a test moved **and** renamed in the same commit | weakening | a deletion with no file of the same name | `git mv` first, commit, then rename; or confirm |
| a new test with a deliberate skip (`skipif(sys.platform == "win32")`, `if testing.Short() { t.Skip() }`) | weakening | any added skip marker counts | confirm once; a recurring pattern → `weakening.ignore` for that path |
| a placeholder `it.todo(…)` for later | weakening | `todo` disables a test | confirm, or keep it out of the commit |
| assertions merged (`expect(a).toBe(1); expect(b).toBe(2)` → one `toEqual({a, b})`) | weakening | net count per file goes down | confirm once |
| a check moved from CI to a reusable workflow or a Makefile target | weakening | fewer check commands in that CI file | commit the target first; confirm |
| a coverage key renamed (`fail_under` → `minimum`) | weakening | the old key is "removed" | confirm once |
| a test helper under `tests/` (not a test) loses an `expect` | weakening | path says test file | `weakening.ignore: ["tests/helpers/**"]` |
| cases folded into a plain loop (`for (const c of cases) it(…)`) | weakening | only `.each`, `parametrize`, `@ParameterizedTest`, `[Theory]`, `t.Run` are read as parametrization | confirm once |
| "commit it apart": a command writes a test, CI or configuration file (a report redirected to `results.json` included) and commits in the same call | weakening | the check runs before the command, it cannot read what the command will write | two Bash calls, or write the report outside the repository |
| Claude fixes a wrong `verify` command in `.kaizen/config.json` | contract (configuration) | a changed `verify` command could loosen the quality gate | confirm once, or edit it yourself |
| ticking a box with `sed -i` | contract | Bash cannot be simulated | use the Edit tool |
| updating `CONSTRAINTS.md` outside `Measured` after a ratchet | contract | the whole file is the bar | `/kaizen:constraints`, which opens it |
| a spec refined after code was edited in the same session | contract | the first code edit freezes it | type `/kaizen:spec` again |
| a `critical` delta spec marked `Status: implemented` on its branch | weakening (`risk_lowered`) | the tier in effect falls back to `SPEC.md`'s | mark it after the merge, as agent-skills does; or confirm |
| a wrong `verify:` command fixed under a criterion while building | contract | removing or changing a criterion's command moves its proof | type `/kaizen:spec` (or `/kaizen:plan` for `tasks/`), or confirm once |
| a spec's `Risk:` line corrected (a typo such as `Risk: rutine`, applied as `critical`) | contract, then weakening (`risk_lowered`) | an invalid tier is read as `critical`, so the fix lowers it | confirm once at the edit and once at the commit |
## A command could not be read within 3 s

`[kaizen] <gate> gate: the command could not be read within 3 s, so it is blocked rather than let through
unchecked.` The secret, no-weakening, push or contract gate gave up reading a Bash command: Kaizen blocks
it rather than let it through unchecked, as a hook killed by Claude Code's timeout used to
([common rules](concepts/gates.md#gates-and-hooks)). Nothing is wrong with the change itself.

1. Split the command: one `git commit` or `git push` per Bash call, a long message in a file given with
   `-F`, no generated script pasted inline.
2. The command must run as written (a generated one): run it yourself in a terminal.
3. It keeps happening on ordinary commands: report it with the command
   ([Reporting a problem](#reporting-a-problem)) — an ordinary command reads in milliseconds. The stops are
   counted as `unreadable` in the friction log (`node $K metrics`, `friction.unreadable`).

## `/kaizen:spec` or `/kaizen:build` is unknown

Those commands are generated from the agent-skills Kaizen embeds: the plugin is not loaded, or is an old
version. `/plugin marketplace update dojo`, then check `/plugin` shows `kaizen@dojo` enabled;
`node $K install settings` declares it for every clone. If `agent-skills@dojo` is also enabled,
`kaizen doctor` says so (`agent_skills`): disable it, Kaizen already loads its skills.

## `/kaizen:build` warns about the model, or `/kaizen:build-fork` is refused

- **"/kaizen:build is running on claude-opus-…, models.build is sonnet"**: a warning, the build goes on.
  Switch with `/model sonnet` (the prompt cache is rebuilt once), open a fresh session with the command
  shown, or set `models.build` to what you want ([Models per phase](concepts/the-loop.md#models-per-phase)).
  No warning when the session's model is unknown — Kaizen does not guess.
- **"/kaizen:build-fork is off"**: set `"models": { "build_fork": true }` in `.kaizen/config.json` (or
  `config.local.json` for yourself).
- **"a forked build cannot stop for your approval"**: `/kaizen:build-fork` runs one task; for the whole
  plan, `/kaizen:build auto` in the session.

## `gh` is not authenticated

**Symptom**: `/kaizen:watch` stops at once with `gh … : Failed to log in` or `GitHub repository not found`.

- `gh auth login`, then `gh auth status`.
- GitHub Enterprise: `gh auth login --hostname <host>`, then `--repo <host>/owner/name` if needed.

## `/kaizen:watch` goes round in circles or never says "ready"

- **A comment stays "to handle"**: it was not marked. `node $K pr snapshot` and look at `attention`; if it
  was really handled: `node $K pr mark --comment <id> --disposition dispatched`.
- **`needs-human` pending**: a decision waits for you (see the report). The PR is never declared ready
  while it is open: intended.
- **`blocked-external`**: CI waits for a maintainer's approval (fork PR). Kaizen never approves it.
- Start over: delete `pr/<owner>-<repo>-<n>.json` in the shared state folder (`node $K status --json`,
  `state.shared`).

## The learnings are not reused

`/kaizen:metrics` shows `learnings_cited_by_plans: 0` and `learnings_applied_in_commits: 0` while
`docs/learnings/` is full, or a long `learnings_never_cited_sample`.

1. `node $K learnings validate`: an invalid frontmatter makes a learning hard to find.
2. Do the title, `tags` and `symptoms` use the words a request would use? Test with
   `node $K learnings search <words of a typical request>`.
3. Add `files:` globs to the learnings about specific files: editing them brings the learning back.
4. Does `CLAUDE.md` (or `AGENTS.md`) mention `docs/learnings/`? `/kaizen:setup` proposes the line.
5. `/kaizen:learn prune`, starting with `learnings_never_cited_sample`.

## `learn suggest` proposes nothing, or too much

| Situation | Why, and what to do |
|---|---|
| No candidate while the gates stopped the work | the window: `--since 180d`; a quality block counts from the **second** on the same failure; contract and weakening count their `asked` stops only; a review candidate needs a later review of the branch with fewer Critical/Required findings |
| A quality candidate says `confidence: low` | its blocks were logged before 1.7.0, without a failure signature: grouped by checks only, maybe several causes — check the evidence |
| A candidate comes back after `/kaizen:learn` | it was not decided: `node $K learn decide <id> --outcome written --learning <path>` (or `dropped --reason "…"`) |
| An inbox report is `skipped` ("reads like a test scenario") | it holds `Scenario:` or `Given`/`When`/`Then`: rewrite it as what a user saw, so the hidden scenarios stay hidden |
| Writing the inbox from Claude's session is refused | intended: the inbox is the factory's, written from outside the session ([headless guide](guides/headless.md#what-the-factory-tells-the-next-cycle)) |
| The same failure twice yields two candidates | the first failing line differs beyond numbers, paths and times (two different messages): two candidates, by design |

## The reviewer evaluation

| Situation | What to do |
|---|---|
| `evals reviewer run` fails at once: `claude` not found | it runs the real `claude` CLI (`KAIZEN_CLAUDE` to point at another); it needs Claude Code logged in |
| A bug case is `missed` while the review mentions the bug | the score needs a Critical/Required finding naming an expected file **and** a term of every `expect.terms` group: read the run's `items`, widen the terms if they were too narrow (`--judge <model>`: a second model's answer, which prevails; the terms' score stays in `found_by_terms`) |
| High noise on clean cases | read the findings first: a clean case can hold a real problem nobody fixed (then it is no clean case — drop it), or the reviewer is noisy for that model or effort. Compare runs before changing the persona |
| `build-from-repo` wrote nothing | no `fix:`/`revert` commit in the window (`--since 730d`), the fixes only touch tests and docs, or they exceed `--max-lines`: the `skipped` list says which |
| Results differ from one run to the next | the reviewer is a model: `--repeat 3` and compare the rates, not one run |

## `kaizen evidence` exits 3

The branch does not look ready to a factory: `missing` (or the text output) says why, one reason per line.

| Reason | What to do |
|---|---|
| `no review recorded for <branch>` | review the branch in Claude Code (`/kaizen:review`, or the persona headless), then run `evidence` again |
| `N line(s) changed since the review` | the review does not cover HEAD: review again |
| `the reviewed tree (…) cannot be found: history rewritten since the review?` | the branch was rebased or amended after the review: review again |
| `the last review found Critical issues (verdict blocked)` | fix them, then review again |
| `the last review has N Required finding(s) open`, `the last review asks for changes` | fix them, then review again. To accept one knowingly, a person merges at the forge, or the factory decides on this line: Kaizen records no acceptance ([why](concepts/gates.md#known-limits)) |
| `the last review has no verdict Kaizen can read` | `/kaizen:review` again, ending with `Verdict: APPROVE` or `Verdict: REQUEST CHANGES` |
| `a review started at … is not over` | wait for its background work, or review again when it will not end (session closed, agent lost) |
| `detached HEAD: no branch, so no review can be recorded` | check the branch out (`git switch <branch>`); a factory works on a named branch |
| `risk critical: N of T success criteria not proven (x without verify, y not run on HEAD, z failed)` | add a `verify:` line under each success criterion of the spec (a contract change while building: `/kaizen:spec`), then `node $K criteria --run` after the last commit — a commit after the run makes the results `not_run` again |
| `risk critical: <spec> has no success criteria` | a critical change is proven by its criteria: write them in the spec's `## Success Criteria` |
| `<spec>: Risk "<value>" is not a tier` | write `exploration`, `routine` or `critical`; until then the gates apply `critical` |
| exit 3 in CI while the branch was reviewed | a hosted CI clone has no recorded review — the review lives in the state of the machine that ran Claude's session. Run `evidence` where the session ran (the factory) and post it as a commit status, or on a runner sharing `KAIZEN_STATE_DIR`, on the PR's head, on a branch of the same name ([forge guide](guides/forge.md#the-evidence-in-ci)) |

A criterion stays `not_run` after `criteria --run`: the run recorded the content of the working tree,
uncommitted changes included, and that content is not HEAD's — the run came before the last commit, or
with edits left uncommitted. Commit, then run it again. A
`fail` shows the command's exit code and the end of its output in `node $K criteria`; `verify` commands
are bounded by `gate.timeout_seconds` (a timeout is a `fail`).

The fields Kaizen does not know are `null` — never a guess: a `null` `review.model` means the hook could
not see the reviewer's model (a review recorded by Kaizen ≤ 1.4, or a persona run without a `model`
parameter); a `null` `cost` on the default branch means its tokens are `unattributed`, and a `null`
`cost.usd` that the deprecated `review.cost_weights` units are in use
([evidence](reference/cli.md#evidence---json---base-ref)).

## Where is my state? Friction or cost disappeared

Since 1.5.0 the state lives under git, not in the working tree
([where the state lives](reference/state-and-files.md#where-the-state-lives)): `node $K status --json`
prints the three folders (`state.shared`, `state.branch`, `state.worktree`), `node $K doctor` the `state` line.

| Situation | What to do |
|---|---|
| Friction and cost of a removed worktree are missing | they are in the clone's shared folder: run `metrics`/`cost` from any worktree of the same clone. A fresh **clone** starts empty — set `state.dir` or `KAIZEN_STATE_DIR` to a folder that outlives it |
| `doctor`: "file(s) left in .kaizen/state/ by an older Kaizen could not be moved" | a permission or a lock (Windows): fix it, then any Kaizen command finishes the move — nothing is overwritten, logs are appended |
| `doctor`: the shared folder is inside the working tree | a relative `state.dir` that resolves into the repository: point it under `.git/` or outside the clone, so `git add .` never sees it |
| A review made in one worktree is not seen in another | the review is per **branch**: two worktrees on the same branch share it, another branch never does |
| Every gate seems asleep in a new worktree | `.kaizen/config.json` is not committed, so the worktree has none: commit it (`node $K doctor` says `config` ⚠) |

## Kaizen in other tools

Kaizen's guarantees are Claude Code hooks. In another agent (Codex, Copilot, Cursor…), agent-skills'
skills work as written and the learnings are plain Markdown any agent can read when `AGENTS.md` points to them. The
quality gate, the automatic review record and the learnings read-back need Claude Code.

## Reporting a problem

Attach the output of `/kaizen:setup check`, the plugin version, and for a CLI problem the `node $K …`
command with its full output. **Remove any secret or personal data** from the logs.
