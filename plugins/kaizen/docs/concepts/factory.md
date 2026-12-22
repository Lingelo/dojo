# Kaizen inside a software factory

> Kaizen stops at a pull request that looks ready. What judges the product, and decides the merge, has to
> live where the agent that wrote the code cannot see it.

When agents run unattended — batches started at night, one "lead" agent you talk to instead of a dozen
sessions — the question is no longer "did the agent follow the method?" but "is the product better, and
who says so?". Kaizen answers the first question. This page describes the rest of the factory around it,
as run by Kaizen's author: who does what, what each role may see, and how to build the same loop.

![Kaizen inside a software factory: you talk to one lead; the lead hands a batch to a generator (Claude Code with agent-skills' method and Kaizen's gates) that opens a pull request with green CI, followed to "looks ready"; outside the generator's reach, the PR's build is served as a preview, a separate evaluator plays hidden scenarios on it, the report is compared with the reference, the merge is proposed only if the score rises with no regression, you merge, the published product becomes the new reference, and what is left becomes the next defect report](../media/diagrams/factory.svg)

## The roles

| Role | Who | Sees | Does not see | Hands back |
|---|---|---|---|---|
| **Human** | you | everything | — | the intent, the arbitrations, the approved scenarios, the merge order |
| **Lead** | one agent you talk to (a chat bot, a terminal session) | your requests, the generator's summaries, the evaluator's reports | — | the work split into batches, the prompts, the decision to propose a merge |
| **Generator** | Claude Code with Kaizen (and the agent-skills it embeds) | the project's code | the scenarios, the evaluator's reports | a branch, commits, a pull request with green CI |
| **Evaluator** | Claude Code in a separate session | the product (a browser), the published data, the scenarios | the project's code | a report: a verdict per scenario and a satisfaction score |
| **Orchestrator** | a loop script, and scheduled runs | `kaizen status --json`, `kaizen evidence --json`, the logs | — | the sequence of steps, the logs; never a push, never code |

The column that matters is **does not see**. The generator is judged on scenarios it never read; the
evaluator judges a product whose code it never read. Neither can bend the other's work towards its own.

## Where each thing belongs

| Layer | Job | Stops at |
|---|---|---|
| [agent-skills](https://github.com/addyosmani/agent-skills) | **the method** in the generator's session: spec, plan, build test-first, review | the work it is asked to do |
| **Kaizen** | **holding the method**: gates that block (red checks, frozen contract, no weakened test, no secret, review before push), the memory between cycles, the PR followed to "looks ready", the measure | a pull request that looks ready — it never merges ([Positioning — Limits](../positioning.md#limits)) |
| **The factory** | what Kaizen deliberately does not do: hidden scenarios, independent evaluation, the merge decision, orchestration, what happens after the merge | your merge order |

Kaizen's gates see the generator's diff and the generator's own contract (`SPEC.md`, `tasks/`,
`CONSTRAINTS.md`). That is enough to stop an agent from quietly lowering a bar it wrote, not to tell
whether the product does what a user wants. The factory adds a second opinion that the generator cannot
read, let alone edit ([The agent does not grade its own work](gates.md#the-agent-does-not-grade-its-own-work)).

## The loop

1. **Intent.** You say what you want. The lead rephrases it and splits it into batches.
2. **Scenarios.** The lead proposes usage scenarios in plain language; you approve them. They are stored
   **outside the repository**, where the generator cannot read them.
3. **Reference.** The evaluator plays every scenario on the live product: the starting score.
4. **Generation.** The generator works in a worktree, with agent-skills' method (`/kaizen:spec`,
   `/kaizen:plan`, `/kaizen:build`, `/kaizen:review`) and Kaizen's gates. Its prompt carries a **defect
   report** written the way a user would experience the defects — never the scenarios themselves.
   The generator reviews and **pushes its own branch**, in Claude Code, so the review gate sees the push.
   The spec's [risk tier](gates.md#risk-tiers) sets how much is asked: at `critical` the push waits for
   a person, even reviewed — the factory routes it to one or stops at the reviewed branch.
5. **Evidence.** The orchestrator runs `node $K criteria --run` (the spec's `verify:` commands, on HEAD),
   then `node $K evidence --json` in the worktree: a PR is opened only when it exits 0 — a review
   recorded, covering HEAD exactly, with no Critical finding, and at `critical` every success criterion
   proven by its command. Otherwise the generator gets another fix-and-review phase; `missing` says why.
   The criteria are the generator's own checks, written in the spec it wrote: evidence of method, never a
   substitute for the scenarios it cannot read.
6. **CI.** The pull request is opened, the evidence in its body; green CI is required, and
   `/kaizen:watch` drives it to "looks ready".
7. **Preview.** The PR's build is served locally against production data.
8. **Evaluation.** The evaluator plays every scenario again, on the preview.
9. **Decision.** Compared with the reference, the PR is **mergeable only if the score rises and no
   scenario that was satisfied regresses**. The report is posted as a comment on the PR. The merge stays
   on your order (unless you delegated it for a given project).
10. **After the merge.** The published product becomes the new reference; the remaining defects become the
    next defect report — and one file each in Kaizen's **inbox**, written as a user saw them, never as the
    scenario ([the inbox](learnings.md#the-inbox-what-a-factory-saw)). `/kaizen:learn harvest` reads them
    with the gates' friction (`learn suggest`), keeps the lessons that pass the durability test and says
    why the others were dropped.

## The orchestrator does not go around the generator

The orchestrator sequences; it never does the generator's work. Each shortcut switches a gate off
without anyone deciding it:

- **No push for the generator.** Kaizen's review gate only sees pushes made in Claude Code: a branch
  pushed by the orchestrator is a branch nobody checked was reviewed.
- **No code, no spec, no test written between phases.** What the orchestrator changes is not reviewed,
  not gated, not measured, and not charged to the work item.
- **The method's commands, not home-made prompts.** Without `/kaizen:spec` and `/kaizen:plan` there is no
  `SPEC.md` nor `tasks/`: the frozen contract has nothing to freeze, the learnings nothing to match.
- **No PR without a ready evidence.** `kaizen evidence` exits 3 when the branch is not ready by Kaizen's
  standards; the factory treats that as a failed step, never as a warning.

How to drive it, phase by phase, with a minimal orchestrator script: [Headless](../guides/headless.md).
The state the orchestrator reads (friction, cost, reviews) lives under git, so removing the generator's
worktree keeps it ([where the state lives](../reference/state-and-files.md#where-the-state-lives)).

## Do it yourself

**Scenarios.** Write them as user stories in plain language — who, what they do, what they should
observe — not as test code. Keep them in a folder outside the repository, approved by you. They are the
holdout set: the moment the generator can read them, it can fit them.

**Keep the generator out.** A deny rule on the folder is the first layer. In Claude Code's permission
rules, a path that starts with a single `/` is not an absolute path; an absolute path starts with `//`:

```sh
claude -p "<the batch prompt and the defect report>" --disallowedTools "Read(//srv/factory/**)"
```

It is not a wall: the deny is applied to Grep and Glob on a best-effort basis, and a Bash command can
still read a denied file ([Claude Code permissions](https://code.claude.com/docs/en/permissions)). For a
real separation, put the scenarios where the generator's session cannot reach them at all: another
machine, another user account, or Claude Code's sandbox with the unsandboxed retry turned off (otherwise
a command the sandbox stopped can run again outside it).

**An evaluator without the code.** Run it in a separate session, started from a folder that holds no
copy of the repository, with a browser tool (for example the Playwright MCP server). Give it the
scenarios, the URL (the live product for the reference, the preview for a PR) and the format of the
report. Ask for a verdict per scenario — satisfied, not satisfied, undetermined — with the evidence
(what it did, what it saw, a screenshot), and a satisfaction score: the share of scenarios satisfied.
An example of the format (the values are illustrative):

```json
{
  "url": "http://localhost:4173",
  "satisfaction": 0.75,
  "scenarios": [
    { "id": "S3", "verdict": "not_satisfied", "evidence": "the list is empty after choosing a city" }
  ]
}
```

**A defect report, not the scenarios.** What the generator receives is what a user would report: "after
choosing a city, the list stays empty". It carries the symptom, not the scenario's wording or its
expected observations, so fixing the defect does not mean fitting a test.

**A decision rule you can check.** Mergeable only if the satisfaction score is higher than the reference
**and** no scenario satisfied in the reference is unsatisfied on the preview. Anything undetermined, and
every regression, is read by a human.

**What it catches.** On the first pass of this factory, the evaluator found **5 scenarios satisfied out
of 9** on a pull request whose CI was green. Green CI said the code did what its tests checked; the
scenarios said the product did not yet do what a user would try. That gap is what the hidden scenarios
are for.

## Limits

- **The evaluator is an LLM.** A verdict can be wrong, in either direction. Undetermined verdicts and
  regressions are read by hand before a merge.
- **The gates stop forgetfulness, not cheating.** Kaizen's hooks keep an agent from quietly moving the
  goalposts it can see; an intermediate script is enough to get around a hook. The real separation is the
  factory's: scenarios the generator cannot read, an evaluator that cannot read the code — and the forge's:
  branch protection, required checks, code owners ([the forge guide](../guides/forge.md)).
- **The reviewer is a model too.** Kaizen's review gate trusts `kaizen:code-reviewer`; measure it on real
  past bugs after each model or persona change
  ([the reviewer, measured](metrics.md#the-reviewer-measured-evals-reviewer)).
- **Scenarios that depend on the time of day** (how fresh the data is, what is open now) can change
  verdict from one run to the next with no change in the code. Write them so the observation holds at
  any hour, or mark them and compare them apart.
- **A deny rule is a first layer.** See above: the boundary that holds is the one the generator's
  process cannot cross.
- **Not in Kaizen.** The scenarios, the evaluator, the preview, the decision and the loop script are not
  part of the plugin; this page describes how they fit together, not a feature to turn on. Kaizen's part
  of the contract is `kaizen evidence` (`kaizen.evidence/1`) and `kaizen status --json`
  (`kaizen.status/1`): stable outputs the factory reads, not a factory.

## References

- Justin McCarthy (StrongDM), [Software Factories And The Agentic Moment](https://factory.strongdm.ai/),
  February 6, 2026 — scenarios stored outside the codebase "similar to a 'holdout' set in model
  training", satisfaction as the fraction of trajectories that likely satisfy the user, and the Digital
  Twin Universe (behavioral clones of the third-party services the software depends on).
- Ryan Lopopolo (OpenAI), [Harness engineering: leveraging Codex in an agent-first world](https://openai.com/index/harness-engineering/),
  February 11, 2026 — "Humans steer. Agents execute."
- Justin Young (Anthropic), [Effective harnesses for long-running agents](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents),
  November 26, 2025 — an initializer agent, then a coding agent working one feature at a time from a
  feature list and a progress file.
- Prithvi Rajasekaran (Anthropic), [Harness design for long-running application development](https://www.anthropic.com/engineering/harness-design-long-running-apps),
  March 24, 2026 — planner, generator and evaluator; "agents reliably skew positive when grading their
  own work", so the evaluator is separate and plays the live app through Playwright.
- Birgitta Böckeler, [Harness engineering for coding agent users](https://martinfowler.com/articles/harness-engineering.html)
  (martinfowler.com), April 2, 2026 — guides (feedforward controls, before the agent acts) and sensors
  (feedback controls, after it acts). In those terms, agent-skills' skills are guides; Kaizen's gates and
the factory's evaluator are sensors.
- Anthropic, *The path to an AI-native SDLC*, December 2026 — how much a person reads follows the risk:
  the result for exploration, the test results and remarks for routine work, every step from the spec to
  production for critical work. Kaizen's [risk tiers](gates.md#risk-tiers) apply it to the gates.
- DORA, [State of AI-assisted Software Development 2025](https://dora.dev/research/2025/dora-report/) —
  AI as "an amplifier, magnifying an organization's existing strengths and weaknesses".
