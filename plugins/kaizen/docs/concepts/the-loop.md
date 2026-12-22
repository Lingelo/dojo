# Kaizen around agent-skills

> Each unit of work must make the next one easier.

![Kaizen around agent-skills: agent-skills' commands on top, Kaizen's hooks under them, the PR followed to "looks ready", the merge left to you, learnings written to the project memory and read back by the next spec](../media/diagrams/kaizen-loop.svg)

## Who does what

AI coding agents take the shortest path to "done" and skip the invisible senior-engineer work: the
spec, the tests, the review, the scope. Two complementary answers:

| | agent-skills (Addy Osmani) | Kaizen |
|---|---|---|
| How | **written discipline**: each skill is a process with exit criteria, a table of excuses and their rebuttals, red flags, evidence to show | **enforced discipline**: hooks that block, whatever the agent intends |
| Covers | spec, plan, build, test, review, ship, constraints, simplification, performance, and a skill per concern (security, API design, observability…) | the gates around that work, the memory between cycles, the PR until it is ready, the measure |
| Lives in | `plugins/kaizen/agent-skills/` (embedded: a copy, synced from upstream by pull request, never edited) | `plugins/kaizen/` |

Kaizen never redoes what agent-skills does. It embeds it — one plugin to install — has four skills of
its own, and runs agent-skills' commands, skills and personas under its prefix.

## The commands

| Step | Command | Done by | Output |
|---|---|---|---|
| Set up (once) | `/kaizen:setup` | Kaizen | `.kaizen/config.json`, Kaizen declared for every clone, guard rails checked |
| Quality bar (optional, once) | `/kaizen:constraints` | agent-skills | `CONSTRAINTS.md`, its floor guard installed |
| Idea (optional) | `/kaizen:ideate` | agent-skills' `interview-me` and `idea-refine` | one refined concept, the `/kaizen:spec` to run |
| What | `/kaizen:spec` | agent-skills | `SPEC.md` |
| How | `/kaizen:plan` | agent-skills | `tasks/plan.md`, `tasks/todo.md` |
| Build | `/kaizen:build` (`auto`) | agent-skills | one commit per task, tests first |
| Prove | `/kaizen:test` | agent-skills | a failing test first; Prove-It for a bug |
| Something broke | `/kaizen:debug` | agent-skills' `debugging-and-error-recovery` | root cause fixed, with its test |
| Check | `/kaizen:review` | agent-skills, recorded by Kaizen | five-axis review, the push allowed |
| Launch | `/kaizen:ship` | agent-skills | go/no-go checklist |
| Follow | `/kaizen:watch` | Kaizen | the PR driven to "looks ready" |
| **You merge** | — | you | Kaizen never merges |
| Learn | `/kaizen:learn` | Kaizen | one durable lesson in `docs/learnings/` |
| Measure | `/kaizen:metrics` | Kaizen | DORA approximated, learnings reuse, friction, cost |

At any point, when the work calls for it (agent-skills' skills, through Kaizen's entry points):

| When | Command | Output |
|---|---|---|
| A decision worth keeping | `/kaizen:adr` | an Architecture Decision Record |
| Untrusted input, auth, secrets, data | `/kaizen:security` | findings by severity, each with its fix |
| A plan or a claim that must hold | `/kaizen:doubt` | an adversarial review and a verdict |
| Something to remove or replace | `/kaizen:migrate` | a deprecation or migration plan with rollback |

Around them: `/kaizen:code-simplify`, `/kaizen:webperf` and `/kaizen:a11y` (agent-skills), and `/kaizen:build-fork`
(one build task forked on Sonnet, [off by default](#models-per-phase)). The `/kaizen:` commands of
agent-skills are generated from its own (`commands/`, by `scripts/aliases.mjs`, refreshed with each
agent-skills update), as are its personas (`agents/`: `kaizen:code-reviewer`…); its skills load as
`kaizen:<skill>`.

## What runs without being asked

15 hook registrations ([Gates and hooks](gates.md)):

- editing a code file turns the **quality gate** on: no end of turn on red checks;
- agent-skills' **review records itself**, and an unreviewed branch is not pushed without your say;
- a **commit carrying a secret** is refused;
- while building, the spec's success criteria, the tasks' acceptance criteria and `CONSTRAINTS.md` are
  **frozen**, and a commit that **weakens verification** (tests skipped or deleted, assertions dropped,
  thresholds lowered, CI made non-blocking) stops and asks you;
- writing `SPEC.md` or `tasks/`, or editing a file a learning is about, **brings the learnings back** —
  and the criteria still without a `verify:` command, or a security-sensitive path under a low
  [risk tier](#how-much-rigour-the-risk-tier);
- each turn's tokens are **charged to the work item** (`kaizen cost`);
- with `models.enabled`, `/kaizen:build` started on another model than `models.build` is **said**.

## Who decides what

| Decision | Who |
|---|---|
| What to build, the scope, the trade-offs | **you**, through agent-skills' interview and spec |
| How to build it, within the plan | Claude, following agent-skills' process |
| Whether checks pass, whether a review happened, whether a push may go | **deterministic gates** (Kaizen's hooks), not Claude's word |
| Skipping the review | **only you**: Claude asks (the review first), you confirm in Claude Code's prompt |
| Changing a success criterion while building, weakening a check | **only you**: Claude asks (keeping it first), you confirm in Claude Code's prompt, or type `/kaizen:spec` |
| Merging, deploying | **only you**, with your own tools |
| How much rigour the work deserves (`Risk:` in the spec) | **you**, in the spec; changing it while building is a contract change |

## How much rigour: the risk tier

Not every change deserves the same ceremony. The spec declares its tier — a `Risk:` line in its header,
`routine` when it says nothing (`risk.default`) — and the gates follow it
([Risk tiers](gates.md#risk-tiers), after Anthropic's *The path to an AI-native SDLC*, December 2026):

| Tier | For | What changes |
|---|---|---|
| `exploration` | a spike, a prototype, a throwaway | an unreviewed push is let out up to `max_unreviewed_lines × exploration_factor` lines; `ready` still needs the review |
| `routine` | most work | nothing: today's gates |
| `critical` | auth, payments, data, anything costly to get wrong | every push confirmed by the person, even reviewed; every success criterion proven by a passing `verify:` command; `/kaizen:doubt` and `/kaizen:security` on the plan first |

The proof of a criterion is a command written under it in the spec or the task list
(`` verify: `npm test -- auth` ``, [executable criteria](gates.md#executable-criteria)): `node $K criteria
--run` runs them, `kaizen evidence` reports them. No tier switches off the secret gate, the frozen
contract or no-weakening.

## Knowing where you are

`/kaizen:setup` (backed by `node $K status`) reads the repository and names the next command, first
match wins:

1. Kaizen not initialized → `/kaizen:setup`.
2. The quality gate stopped the last turn → make the checks green.
3. Risk `critical` with a plan, and `/kaizen:doubt` or `/kaizen:security` not yet run on the branch →
   that command first.
4. Tasks left in `tasks/todo.md` → `/kaizen:build`; a spec without tasks → `/kaizen:plan`.
5. Code changed on a branch (the spec and `tasks/` do not count): not reviewed → `/kaizen:review`;
   reviewed and committed → `/kaizen:ship`; reviewed and pushed → `/kaizen:watch`.
6. Otherwise → `/kaizen:spec <what to build>`.

Learning candidates waiting (1.7.0, [`learn suggest`](learnings.md#candidates-from-the-friction-learn-suggest))
add `/kaizen:learn` after the cycle's command — before the next `/kaizen:spec` when the cycle is done —
and never while the checks are red.

## Models per phase

Kaizen sets no model on the commands: without a choice, everything — subagents included — runs on the
session's model. Not every phase needs the same one, nor the same effort. The rule is tokenomics: **Opus
where a weaker answer costs the most later** (deciding, controlling), **Sonnet for executing a detailed
plan** (most of the tokens), and **effort `high` only where a miss is expensive downstream** — the plan
every task follows, the security audit. Opus 5.5 and Sonnet 5.5 default to `medium`, which fits most
work. No Haiku anywhere. The split Kaizen recommends (`DEFAULT_CONFIG.models`):

| Commands | Model | Effort | Why |
|---|---|---|---|
| `/kaizen:ideate`, `spec`, `adr`, `doubt`, `migrate`, `constraints` | Opus | `medium` | deciding; the interview does the work |
| `/kaizen:plan` | Opus | `high` | every task inherits a mistake in the plan |
| `/kaizen:build`, `build-fork` | Sonnet | `medium` (`low` advised for documentation or a mechanical refactor: `/effort low`) | executing a plan Sonnet can follow |
| `/kaizen:test`, `code-simplify`, `webperf`, `a11y` | Sonnet | `medium` | the two audits hand the work to their persona, which carries its own model |
| `/kaizen:debug` | Sonnet | `medium`, then Opus `high` when the quality gate stays stuck | most failures are found on Sonnet; the escalation covers the rest |
| `/kaizen:watch`, `learn`, `metrics` | Sonnet | `low` | follow-up, capture, reporting |
| `/kaizen:review`, `ship` | Opus | `medium` | controlling |
| `/kaizen:security` | Opus | `high` | a miss ships |
| `kaizen:code-reviewer` (persona) | Opus | `medium` | set in its definition (`agents/`), always |
| `kaizen:security-auditor` (persona) | Opus | `high` | set in its definition, always |
| `kaizen:test-engineer` (persona) | Sonnet | `medium` | set in its definition, always |
| `kaizen:web-performance-auditor` (persona) | Sonnet | `low` | set in its definition, always; Lighthouse measures, the persona reads numbers |
| `kaizen:accessibility-auditor` (persona) | Opus | `medium` | set in its definition, always; axe-core and pa11y catch only part of WCAG, the rest (focus, what a screen reader announces, valid but wrong ARIA) is judgment |

The commands' models and efforts are what `node $K status` and `/kaizen:setup` print, with
[`models.enabled`](../reference/configuration.md#models), as the session to open for the next command:
`in a fresh session: claude --model sonnet --effort medium`. The personas' are written into `agents/` by
`scripts/aliases.mjs` (`PERSONA_RUNTIME`), whatever the configuration. Effort levels: `low`, `medium`,
`high`, `xhigh`, `max`, available per model
([Claude Code: effort](https://code.claude.com/docs/en/model-config#adjust-effort-level)).

**One session per phase**, the files carrying the context: `SPEC.md` and `tasks/plan.md` written in the
design session are what the build session reads, the branch is what the review session reads. A fresh
session also rereads less context than a long one. Effort can change mid-session (`/effort high` before
`/kaizen:plan`) without losing the prompt cache; a model cannot.

**Why not `model:` in the commands.** Claude Code supports it, but a command's model only lasts for the
turn it was invoked in: the session model resumes with your next prompt — so the "approve" that starts
`/kaizen:build auto` would build on the session's model anyway. Each model has its own prompt cache:
switching for one command and back recomputes the whole context twice. And `opusplan` only routes plan
mode, which only `/kaizen:plan` enters: spec, review and security would run on Sonnet, the opposite of
the aim. So the commands stay as agent-skills writes them, and the choice is made where it holds — the
session — while the personas, which start a context of their own anyway, carry theirs.

**A build started on the wrong model is said.** With `models.enabled`, typing `/kaizen:build` in a
session on another model family than `models.build` (Opus, by default) shows a warning — `/kaizen:build
is running on claude-opus-5-5, models.build is sonnet: switch with /model sonnet` — and the build goes
on. Claude Code gives a hook the session's model in two places only: `SessionStart`'s `model` (optional:
absent in some sessions, `claude -p` included) and `PostModelSwitch`'s `to_model` (every `/model` switch,
fallback and resume, Claude Code ≥ 2.1.251); `model-hooks.mjs` records them, and falls back on the last
answer's model in the transcript. When none is known — a fresh session whose `SessionStart` carried no
model, before its first answer — it says nothing rather than guess: `status` and `/kaizen:setup` remain
the reminder ([hooks reference](https://code.claude.com/docs/en/hooks#common-input-fields)).

**`/kaizen:build-fork`: one task on Sonnet without leaving the session** (off by default,
`models.build_fork`). The same agent-skills `/build`, single-task mode, run as a forked subagent
(`context: fork`) on Kaizen's `kaizen:fork-builder` agent, which is set to Sonnet, effort `medium`: the
build's tokens go to Sonnet while the session stays on Opus for what comes next. Its limits are those of
a fork ([Claude Code: run skills in a subagent](https://code.claude.com/docs/en/skills#run-skills-in-a-subagent)):

- **one task, never `auto`**: a fork cannot stop for your approval mid-way, so `/kaizen:build-fork auto` is
  refused (`/kaizen:build auto` in the session instead); a task that needs a decision stops and reports;
- **the context is reloaded on every call**: the fork does not see the conversation, it rereads the plan,
  the spec, `CLAUDE.md` and the code each time — cheaper per token, not free;
- **only its final report comes back**: you see the summary, not the steps; its edits, the commit and the
  quality gate (on for the session as soon as it edits code) happen as usual;
- the model is the agent's (Sonnet), not `models.build`: the plugin's files cannot read your configuration.

While `models.build_fork` is off, `/kaizen:build-fork` is refused with how to turn it on (a
`UserPromptExpansion` hook); with it on, `status` offers it next to the fresh session.

**Guard rails for a Sonnet build:**

- a plan Sonnet can execute: per task, the acceptance criteria, the files to touch, the command that
  verifies it (`/kaizen:doubt` on the plan for risky features);
- the quality gate escalates: from block `models.escalate_after` (2) on, it asks for a subagent on
  `models.escalate_to` (Opus) at `models.escalate_effort` (`high`) to find the root cause
  ([The quality gate](gates.md#the-quality-gate)) — the same escalation covers `/kaizen:debug`;
- the review before push stays on Opus — the review session, or the `code-reviewer` persona.

**Turn it on with `models.enabled`** ([Configuration](../reference/configuration.md#models)): `node $K
status` and `/kaizen:setup` then name, with the next command, the session to open for it, `/kaizen:build`
warns when it starts on another model, and the quality gate escalates. It is advice: Kaizen never
changes your model. Off by default, until measured on your own features: the same feature built twice
from the same spec and plan, once on Opus, once on Sonnet with an Opus review, compared with `/usage`,
`node $K cost <item>` ([Cost](metrics.md#cost-work_items-kaizen-cost)), the quality gate's blocks and
the review's findings.

## Where everything lives

![What Kaizen writes in your repo, and who reads it](../media/diagrams/artifacts-map.svg)

No file carries a mutable "status": progress is read from git and from agent-skills' task checkboxes.
Every file: [State and files](../reference/state-and-files.md). Everything Kaizen adds, at a glance:
[Features](../features.md).
