# Kaizen Plugin

**Addy Osmani's agent-skills, made to hold — and each unit of work makes the next one easier.**

<a href="../../media/kaizen/kaizen-presentation.mp4"><img src="../../media/kaizen/kaizen-presentation.jpg" alt="Kaizen presented in 80 seconds: an origami crane climbs a small replica of Mount Fuji, one switchback per step of the cycle" width="100%"></a>

*80-second presentation with voice-over: [watch the video (MP4)](../../media/kaizen/kaizen-presentation.mp4)
· [subtitles](../../media/kaizen/kaizen-presentation.srt). Reproducible source:
[media/kaizen/source/](../../media/kaizen/source/README.md), rendered with the `motion-studio` plugin.*

Kaizen is **the engine around [agent-skills](https://github.com/addyosmani/agent-skills)**,
Addy Osmani's engineering workflows for coding agents, **embedded**: one plugin to install, his whole
workflow under the `/kaizen:` prefix.

- **agent-skills does the work.** Its commands are available under Kaizen's prefix: `/kaizen:spec`,
  `/kaizen:plan`, `/kaizen:build`, `/kaizen:test`, `/kaizen:review`, `/kaizen:ship`,
  `/kaizen:constraints`, `/kaizen:webperf`, `/kaizen:a11y`, `/kaizen:code-simplify` — plus entry points onto its skills
  that have no command: `/kaizen:ideate`, `/kaizen:debug`, `/kaizen:adr`, `/kaizen:security`,
  `/kaizen:doubt`, `/kaizen:migrate`. Each step has an exit criterion,
  a table of rationalizations to refuse, and evidence to show.
- **Kaizen makes it hold**, with hooks you never have to run:
  - Claude cannot end a turn with red checks after editing code;
  - a branch is not pushed without a review, unless you say so;
  - a commit carrying a key or token is refused;
  - the agent does not grade its own work: while building, the spec's success criteria, the tasks'
    acceptance criteria and `CONSTRAINTS.md` are frozen, and a commit that skips or deletes tests,
    drops assertions, lowers a coverage threshold or makes CI unable to fail stops and asks you.
- **Kaizen remembers.** Learnings in `docs/learnings/` come back by themselves when the next spec or plan
  is written, or when a file they are about is edited. Where the work hurt — the quality gate blocked twice
  on the same failure, a frozen contract or a weakening stopped, review findings fixed, a factory's defect
  report — Kaizen proposes candidates (`kaizen learn suggest`); `/kaizen:learn` keeps only those that pass
  the durability test.
- **Kaizen follows the PR and measures.** `/kaizen:watch` drives the PR to "looks ready" (it never
  merges); `/kaizen:metrics` and `kaizen cost` say whether things improve, at what cost per merged
  change, and where changes wait. `kaizen evals reviewer` measures the reviewer the push gate trusts, on
  real past bugs, after each model or persona change.
- **Kaizen can be driven by a factory.** `claude -p` phase by phase, the state kept under git so a
  disposable worktree keeps its measure, and `kaizen evidence` — one stable JSON saying whether the
  branch is ready by Kaizen's standards — for the factory to check before it accepts the PR
  ([headless guide](docs/guides/headless.md)).
- **The rigour follows the risk.** The spec says `Risk: exploration`, `routine` or `critical`: a spike
  pushes without a review under a larger ceiling, a payment flow needs the person to confirm every push
  and every success criterion proven by its `verify:` command (`kaizen criteria --run`). No tier turns a
  safety gate off ([risk tiers](docs/concepts/gates.md#risk-tiers)).
- **The hard stops are on the forge.** The hooks stop the agent by habit; branch protection, a required
  review, `kaizen weakening scan` as a required check and code owners hold whatever it does
  ([forge guide](docs/guides/forge.md), GitHub Actions and GitLab CI).

DORA 2025 (confirmed by its 2026 ROI report) shows that AI **amplifies**: it raises throughput, but also
instability, except for teams with clear principles, **small batches** and real feedback.
agent-skills writes those disciplines down; Kaizen enforces them and learns from each cycle.

![Kaizen around agent-skills: agent-skills' commands on top, Kaizen's hooks under them, the PR followed to "looks ready", the merge left to you, learnings written to the project memory and read back by the next spec](docs/media/diagrams/kaizen-loop.svg)

> Built on Addy Osmani's [agent-skills](https://github.com/addyosmani/agent-skills) (MIT), embedded
> unmodified in `agent-skills/` and kept up to date by pull request. The learning loop and PR tracking
> come from Every's
> [Compound Engineering](https://github.com/EveryInc/compound-engineering-plugin) (MIT, see
> [LICENSE](LICENSE)); the delivery practices from [DORA](https://dora.dev/research/). Kaizen adds
> hook-enforced gates, a zero-dependency CLI, tests and end-to-end evals.

## Language

Kaizen is written in English: skills, CLI and hook messages, documentation. Claude still **talks to you
in your language**, and the learnings and PR replies it writes follow `language` in
`.kaizen/config.json` (`auto` = the language of the conversation).

## Documentation

- **[Getting started](docs/getting-started.md)** — install, then a first feature from spec to merge
- **[Features](docs/features.md)** — everything Kaizen adds, when it runs, how to turn it on or off
- **[Guides](docs/README.md#guides)** — [setup](docs/guides/setup.md), [learn](docs/guides/learn.md), [metrics](docs/guides/metrics.md), [watch](docs/guides/watch.md), [headless: driven by a factory](docs/guides/headless.md), [the stops at the forge](docs/guides/forge.md)
- **[How it works](docs/README.md#how-it-works)** — [Kaizen around agent-skills](docs/concepts/the-loop.md), [gates and hooks](docs/concepts/gates.md), [learnings](docs/concepts/learnings.md), [metrics](docs/concepts/metrics.md), [inside a software factory](docs/concepts/factory.md)
- **Reference** — [CLI](docs/reference/cli.md) · [configuration](docs/reference/configuration.md) · [state and files](docs/reference/state-and-files.md) (where every file lives)
- [Troubleshooting](docs/troubleshooting.md) · [Positioning](docs/positioning.md) · [Changelog](CHANGELOG.md)

## Installation

```json
{
  "extraKnownMarketplaces": { "dojo": { "source": { "source": "github", "repo": "Lingelo/dojo" } } },
  "enabledPlugins": { "kaizen@dojo": true }
}
```

One plugin, agent-skills included, in the versioned `.claude/settings.json`: `/kaizen:setup` writes it for you
(`node $K install settings`). Prerequisites: Node ≥ 18 and git; `gh` for pull requests. No npm
dependency.

## Start here

| # | Command | What happens |
|---|---|---|
| 1 | `/kaizen:setup` | once per repo: config, the verification commands the quality gate runs, Kaizen declared for every clone, guard rails checked |
| — | `/kaizen:ideate <rough idea>` (optional) | a vague idea clarified (one question at a time), widened, stress-tested and narrowed to one concept |
| 2 | `/kaizen:spec <what to build>` | agent-skills interviews you and writes `SPEC.md` (a change to a shipped feature: a delta `SPEC-<change>.md`); Kaizen adds the matching learnings to the context |
| 3 | `/kaizen:plan` | small tasks with acceptance criteria and files in `tasks/todo.md` |
| 4 | `/kaizen:build` (or `/kaizen:build auto`) | one task at a time, test first, one commit per task; the quality gate holds every turn that edits code |
| 5 | `/kaizen:review` | five-axis review; Kaizen records it, so the push is allowed |
| 6 | `/kaizen:ship`, then `/kaizen:watch` | go/no-go checklist, the PR opened, then followed until it looks ready |

Then **you merge**, and `/kaizen:learn` keeps what was not obvious. Lost? `/kaizen:setup` says where the
repo stands and what to run next — with `models.enabled`, also the session to open for it (Opus to
decide and review, Sonnet to build, effort `high` only for the plan and the security audit:
[Models per phase](docs/concepts/the-loop.md#models-per-phase)), and `/kaizen:build` says when it starts
on another model.

## The commands

**agent-skills' commands, under Kaizen's prefix** (generated from
`agent-skills/.claude/commands/` by `scripts/aliases.mjs`; they run its skills, embedded in Kaizen as
`kaizen:<skill>`, and its personas as `kaizen:code-reviewer`, `kaizen:security-auditor`,
`kaizen:test-engineer`, `kaizen:web-performance-auditor`, `kaizen:accessibility-auditor` — on Opus `medium`,
Opus `high`, Sonnet `medium`, Sonnet `low` and Opus `medium`; which model for which phase:
[Models per phase](docs/concepts/the-loop.md#models-per-phase)):

| Command | What it does |
|---|---|
| `/kaizen:spec` | spec-driven development: objective, commands, structure, style, tests, boundaries Always / Ask first / Never, success criteria |
| `/kaizen:plan` | small verifiable tasks with acceptance criteria, files and dependencies (`tasks/plan.md` naming its `Source spec:`, `tasks/todo.md` — or the issue tracker the project names) |
| `/kaizen:build` | incremental implementation, test first, one commit per task; `auto` runs the whole plan after one approval, from the active delta spec when there is one |
| `/kaizen:test` | test-driven development; for a bug, the Prove-It pattern (a failing reproduction first) |
| `/kaizen:review` | five-axis review: correctness, readability, architecture, security, performance |
| `/kaizen:ship` | pre-launch checklist with specialist personas, go/no-go |
| `/kaizen:constraints` | the quality bar as `CONSTRAINTS.md`: floor, thresholds with their command, ratchets, dated exceptions |
| `/kaizen:webperf` | web performance audit (Core Web Vitals) |
| `/kaizen:a11y` | accessibility audit against WCAG 2.2 AA (keyboard, screen reader, contrast, forms), by the `kaizen:accessibility-auditor` persona; deep with an axe-core or pa11y report, a live URL or Chrome DevTools MCP |
| `/kaizen:code-simplify` | simplification without changing behavior |
| `/kaizen:build-fork` | `/kaizen:build`'s single-task mode run as a forked subagent on Sonnet (`kaizen:fork-builder`): the session keeps its model; never `auto`; off until `models.build_fork: true` |

**Kaizen's entry points onto agent-skills' skills** (agent-skills has the skills but no command;
generated by the same script, they only invoke them):

| Command | What it does |
|---|---|
| `/kaizen:ideate` | brainstorm before the spec: `interview-me` when the idea is vague, then `idea-refine` — diverge, stress-test, converge on one concept, with the matching learnings; ends with the `/kaizen:spec` to run |
| `/kaizen:debug` | `debugging-and-error-recovery`: learnings searched for the symptoms first, then reproduce, localize, fix the root cause with a test that fails without it; `/kaizen:learn` proposed when the cause was not obvious |
| `/kaizen:adr` | `documentation-and-adrs`: an Architecture Decision Record — context, options, decision, consequences |
| `/kaizen:security` | `security-and-hardening`: audit of the branch's changes (or a given area) — untrusted input, auth, secrets, data; findings by severity with the fix |
| `/kaizen:doubt` | `doubt-driven-development`: a plan, decision or claim cross-examined before it stands; verdict and what would change it |
| `/kaizen:migrate` | `deprecation-and-migration`: a deprecation or migration plan — users, strategy (expand/contract for a schema), steps with verification and rollback |

**Kaizen's own skills** (what agent-skills does not do):

| Skill | What it does |
|---|---|
| `/kaizen:setup [check]` | installs Kaizen in a repo, checks the guard rails, says where the repo stands and what to run next |
| `/kaizen:learn [harvest \| prune]` | one durable learning per problem in `docs/learnings/`, every lesson of a branch (starting from the candidates `learn suggest` found), or the corpus pruned |
| `/kaizen:metrics [90d \| cost <item>]` | DORA approximated from git and GitHub, learnings reuse, friction, cost per feature or fix and per merged change, waiting times |
| `/kaizen:watch [PR] [4h]` | follows a PR until it looks ready: feedback first, CI repaired, branch updated only when behind; never merges |

## What guarantees quality

| Guarantee | How | When |
|---|---|---|
| **No end of turn on red checks** | `quality-gate.mjs`, a Stop hook | on by itself once the session edits a code file; off when green; 3 blocks at most, then Claude must say what is still red |
| **No unreviewed push** | `review-gate.mjs`, a PreToolUse hook; `review-hooks.mjs` records agent-skills' review | the review skill (`/kaizen:review`) or the `code-reviewer` persona (`/kaizen:ship`); verdict read from what it wrote, in English or French, once it is over: a Critical finding blocks the same tree, a verdict that cannot be read counts as no review |
| **Skipping the review is yours** | Claude asks, the review first; you confirm in Claude Code's own prompt | `review.require_before_push`: `true` (default), `false` |
| **No secret committed** | `secret-gate.mjs`, a PreToolUse hook | every `git commit` Claude runs, in every repo; `--no-verify` refused |
| **Frozen contract** | `contract-gate.mjs`, a PreToolUse hook; its `--phase` mode on UserPromptExpansion | while building, removing or rewording a success or acceptance criterion, or changing `CONSTRAINTS.md`, is stopped once, then only you confirm it; open in `/kaizen:spec`, `plan`, `constraints`; a change Claude makes to `.kaizen/config*.json` that loosens a gate, the same way |
| **No weakening** | `weakening-gate.mjs`, a PreToolUse hook and a Stop hook | a `git commit` (or a turn) that deletes or disables tests, removes assertions, lowers a threshold or makes CI unable to fail is stopped once, then only you confirm it; read as git will record it (a file rewritten in the same command: commit it apart) |
| **Rigour by risk tier** | `review-gate.mjs`, `kaizen evidence`, `status`, read from the spec's `Risk:` line | `exploration`: unreviewed push under `max_unreviewed_lines × risk.exploration_factor`; `critical`: every push confirmed by you, every criterion proven by a passing `verify:`, `/kaizen:doubt` and `/kaizen:security` first; lowering the tier is a weakening |
| **Criteria with their proof** | `kaizen criteria --run`; the frozen contract covers the `verify:` lines | a criterion's command removed or changed while building is stopped; `evidence` reports each criterion's last result |
| **Learnings read back** | `post-edit.mjs`, a PostToolUse hook | `SPEC.md` or `tasks/` written (with the criteria still without `verify:`); a file a learning names in `files:` edited |
| **Guard rails visible** | `kaizen doctor` | plugin declared, agent-skills loaded once, hooks firing, branch reviewed, floor guard wired, integrity gates registered |

agent-skills' own guard against a weakened bar — its **floor guard** (skipped tests, silenced checks,
stubs, lowered thresholds) — is installed in your repository by `/kaizen:constraints`; `kaizen doctor`
reports whether it runs. Kaizen's two integrity gates are the hook-side complement, with their limits
stated: [The agent does not grade its own work](docs/concepts/gates.md#the-agent-does-not-grade-its-own-work).

## Files in the target repo

```
.kaizen/config.json        configuration (config.local.json = personal override, ignored by git)
.git/kaizen/state/         local state (reviews, ledger, friction, PR tracking: shared by every worktree;
                           session state under .git/worktrees/<name>/) — never versioned, state.dir moves it
docs/learnings/            learnings, one per file (validated frontmatter)
SPEC.md, SPEC-<change>.md, spec/, tasks/, CONSTRAINTS.md   agent-skills' files, read by Kaizen
```

```json
{
  "docs_root": "docs",
  "language": "auto",
  "verify": { "test": "pnpm vitest run", "lint": "pnpm eslint ." },
  "gate": { "max_blocks": 3, "targeted": { "lint": "pnpm eslint {files}" } },
  "review": { "require_before_push": true, "max_unreviewed_lines": 80 },
  "pr": { "max_lines": 400 },
  "models": { "enabled": true }
}
```

Every key: [configuration](docs/reference/configuration.md).

## Reference

### CLI

`K="${CLAUDE_PLUGIN_ROOT}/scripts/kaizen.mjs"` — zero dependency, used by the skills and the hooks.

```bash
node $K status [--json]                        # where the repo stands, next command (and its session, models.enabled)
node $K root                                   # deliverable paths
node $K init [--docs-root d] [--language en]   # .kaizen/config.json and docs/learnings/
node $K config                                 # effective configuration
node $K detect                                 # stack and verification commands
node $K verify [--only test,lint] [--json]     # the checks (exit 1 if red)
node $K doctor [--in-skill] [--json] [--strict]   # are the guard rails on?
node $K install settings                       # kaizen@dojo declared for every clone
node $K gate status | off                      # this session's quality gate
node $K review status | check                 # review state, push decision
node $K secrets scan [--staged | --base <ref>] # possible secrets in the changes
node $K weakening scan [--staged | --base <ref>]   # changes that weaken verification (CI: --base origin/main)
node $K contract status | open | close         # the frozen contract; open/close from your terminal only
node $K learn suggest [--json] [--since 90d]   # learning candidates from the gates' friction, the reviews and the inbox (never written)
node $K learn decide <id…> --outcome written --learning <path> | --outcome dropped --reason "…"
node $K learnings search <words…> | validate | list [--retire] | stats
node $K evals reviewer list | run [--model m] [--repeat n] [--judge m] | compare <a.json> <b.json> | build-from-repo   # the reviewer measured on real past bugs (run: real model calls)
node $K metrics [--since 90d] [--no-github]
node $K cost [item | current] [--since 90d]    # what each feature or fix cost
node $K criteria [--json] [--run]              # the criteria and their verify commands; --run runs and records them (exit 1 if one fails)
node $K evidence [--json] [--base <ref>]       # what a factory checks before the PR (kaizen.evidence/1; exit 0 ready, 3 not)
node $K pr snapshot|watch|mark|threads|reply|resolve|comment|update-branch|overlap …
```

Exit codes: 0 = OK, 1 = red check (verify, secrets scan, weakening scan, review check…), 2 = usage error,
3 = `evidence` not ready. Every
command: [CLI reference](docs/reference/cli.md).

### Hooks

| Event | Script | Role |
|---|---|---|
| `SessionStart` | `scripts/review-hooks.mjs --heartbeat` | records that Kaizen's hooks run here, for `kaizen doctor` |
| `SessionStart`, `PostModelSwitch` | `scripts/model-hooks.mjs --record` | records the session's model, for the build warning |
| `UserPromptExpansion` (`/kaizen:build`, `/kaizen:build-fork`) | `scripts/model-hooks.mjs --command` | with `models.enabled`, warns when the build starts on another model than `models.build`; refuses `/kaizen:build-fork` while `models.build_fork` is off, or for `auto` |
| `UserPromptExpansion` (a `/kaizen:` command you type) | `scripts/contract-gate.mjs --phase` | `/kaizen:spec`, `plan`, `constraints` open the frozen contract for the session; build, test and review commands freeze it |
| `PreToolUse` (Bash) | `scripts/secret-gate.mjs` | refuses a `git commit` adding a key or token, and `--no-verify`; active in every git repo |
| `PreToolUse` (Bash) | `scripts/weakening-gate.mjs` | stops once a `git commit` that weakens verification (tests deleted or disabled, assertions removed, thresholds lowered, CI made non-blocking); the same commit retried goes through Claude Code's prompt |
| `PreToolUse` (Bash, Write, Edit…) | `scripts/review-gate.mjs` | refuses `git push` of an unreviewed branch and direct writes to Kaizen's gate state; a push without a review goes through Claude Code's prompt |
| `PreToolUse` (Bash, Write, Edit…) | `scripts/contract-gate.mjs` | while building, stops once an edit that removes or rewords a success or acceptance criterion, or changes `CONSTRAINTS.md`; the same change retried goes through Claude Code's prompt |
| `PostToolUse` (Write, Edit…) | `scripts/post-edit.mjs` | turns the quality gate on when code is edited; reads learnings back; freezes the contract again on a code edit |
| `PostToolUse` (Agent, Task, Skill) | `scripts/review-hooks.mjs --evidence` | records agent-skills' review (persona at once, skill at the end of the turn) |
| `Stop` | `scripts/quality-gate.mjs` | blocks the end of the turn while the checks are red |
| `Stop` | `scripts/weakening-gate.mjs --stop` | blocks once a turn whose uncommitted changes (files this session edited) weaken verification |
| `Stop` | `scripts/review-hooks.mjs --stop` | records the review from the message that ends it, not while its background work still runs |
| `Stop` | `scripts/ledger-hook.mjs` | charges the turn's tokens to the work item, for `kaizen cost`; never blocks |

### Environment variables

| Variable | Role |
|---|---|
| `CLAUDE_PLUGIN_ROOT` | the plugin's folder, set by Claude Code |
| `CLAUDE_CONFIG_DIR` | where `doctor` looks for your user settings (default `~/.claude`) |
| `KAIZEN_GH` | binary to use instead of `gh` (tests) |
| `KAIZEN_CLAUDE` | binary to use instead of `claude` for the evals (tests) |
| `KAIZEN_STATE_DIR` | a machine-wide folder for the shared and per-branch state, one sub-folder per repository (factories with disposable clones) |
| `KAIZEN_READ_BUDGET_MS` | lowers the Bash gates' 3 s reading budget, never raises it (tests) |

## Quality of the plugin itself

```bash
node --test plugins/kaizen/tests/*.test.mjs    # unit, CLI, gates, hooks, PR (fake gh), contracts
node plugins/kaizen/evals/run.mjs              # end-to-end evals (claude -p, costly)
node plugins/kaizen/evals/run.mjs --model claude-sonnet-5-5 --effort medium   # the same, model and effort pinned (A/B)
node plugins/kaizen/scripts/kaizen.mjs evals reviewer run   # the reviewer on 9 cases from dojo's history (claude -p, ~$1.50)
```

- **Contract tests** check that there are four skills in agent-skills' anatomy (rationalizations, red
  flags, verification checklist), that the `/kaizen:` commands and agents are generated from the embedded
  agent-skills, that every `/kaizen:` and `kaizen:` name exists, that this README lists every CLI command and hook,
  that every page is indexed and every link and anchor resolves, and that every configuration key is
  documented.
- **Diagram tests** hold the SVGs to `docs/media/source/diagrams.mjs` (edit the generator, then run it)
  and to `hooks.json`.
- **CI** (`.github/workflows/kaizen.yml`): Linux, macOS and Windows, Node 18 and 22.
