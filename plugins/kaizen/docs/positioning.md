# Kaizen — positioning

*Kaizen 1.7.1 with agent-skills 0.6.19 (December 24, 2026); the comparison with other tools dates from
November 11, 2026 — the risk tiers and reviewer measured rows were added after it and are not assessed
for the other tools.*

Kaizen is not a method of its own. The method is Addy Osmani's
[agent-skills](https://github.com/addyosmani/agent-skills) — spec, plan, build, test, review, ship,
written as processes with exit criteria — shipped unmodified next to Kaizen in the dojo marketplace.
Kaizen is the engine around it: what agent-skills **asks** the agent to do, Kaizen's hooks **check**.

## Why agent-skills

agent-skills covers the development loop with little ceremony: plain Markdown files (`SPEC.md`,
`tasks/`), one skill per concern, an anti-rationalization table in each, and it already runs in many
agents. Writing another method next to it would only make two to learn. Kaizen adds only what
agent-skills does not do: enforcement, memory, PR follow-up and measurement.

## What each does

| Concern | agent-skills | Kaizen |
| --- | --- | --- |
| Spec, plan, tasks | `/spec`, `/plan`, `SPEC.md`, `tasks/` | reads them; brings the matching learnings back when they are written; freezes their success and acceptance criteria while building (frozen contract) |
| Implementation, tests | `/build`, `/test`, TDD, Prove-It | quality gate: no end of turn on red checks; no commit that deletes or skips tests or drops assertions without your say (no weakening) |
| Review | `/review` (five axes), `code-reviewer` persona | records it by itself; no unreviewed push without your say |
| Quality bar | `/constraints`, `CONSTRAINTS.md`, floor guard | `CONSTRAINTS.md` frozen while building; lowered coverage thresholds and non-blocking CI jobs stopped at commit; `doctor` checks the floor guard is wired |
| The agent grading itself | "the only thing standing between it and main is a test suite the agent also wrote" (instructions) | frozen contract and no weakening: hooks that stop and ask you |
| Risk tiers | — (the same process for every change) | `Risk: exploration\|routine\|critical` in the spec sets the push gate's ceiling, the person's confirmation and what `evidence.ready` requires; lowering it is a weakening ([Risk tiers](concepts/gates.md#risk-tiers)) |
| Executable criteria | success and acceptance criteria as text | a `verify:` command under a criterion, run by `kaizen criteria --run`, frozen with the criterion, reported by `evidence` ([Executable criteria](concepts/gates.md#executable-criteria)) |
| Secrets | `security-and-hardening` skill | no commit carrying a secret |
| Launch | `/ship` go/no-go | — |
| PR after it is opened | — | `/kaizen:watch`: feedback, CI, branch, to "looks ready" |
| Memory between cycles | — | `/kaizen:learn`, read back by hooks; candidates proposed from the gates' friction, the reviews and a factory's defect reports (`learn suggest`), never written without the durability test |
| Measurement | — | `/kaizen:metrics`: DORA approximated, learnings reuse, friction, cost per feature and per merged change, waiting times |
| The reviewer itself | — | `kaizen evals reviewer`: recall on real past bugs, noise on clean changes, after each model or persona change |
| The forge | — | a guide: branch protection, `weakening scan` as a required check (GitHub Actions, GitLab CI), the evidence as a status, code owners ([forge guide](guides/forge.md)) |

## Compared with AI-assisted SDLCs

| Criterion | Spec Kit | Compound Engineering | agent-skills alone | agent-skills + Kaizen |
| --- | --- | --- | --- | --- |
| Shape | toolkit, extensions, workflows | plugin, ~36 skills | plugin, skills + commands + personas | the same + 4 skills and 15 hook registrations |
| Discipline | instructions, opt-in quality-gate extensions | instructions | instructions with anti-rationalization | instructions **and** hooks that block |
| Review | convergence step | multi-agent | five axes, personas | the same, recorded, required before push |
| Learning loop | no | yes, its core | no | yes, read back automatically, fed by the gates' friction |
| PR follow-up | no | `ce-babysit-pr` | no | `/kaizen:watch` |
| Measurement | no | no | no | DORA approximated, friction, cost, per risk tier |
| Risk tiers | not assessed | not assessed | no | three tiers in the spec, applied by the gates |
| Reviewer measured | not assessed | not assessed | no | recall and noise on cases from the repository's history |
| Agents | many | 14 environments | many | agent-skills everywhere; Kaizen's gates in Claude Code |

## Limits

- **Not a team method.** No ceremonies, estimation, portfolio planning or cross-team coordination.
- **No deployment, no observability.** Kaizen stops at the merge-ready PR; merging, deploying and
  watching production belong to your tools.
- **Guard rails against forgetfulness, not against a malicious agent.** An intermediate script is
  enough to bypass a hook. The frozen contract and no weakening keep the agent from quietly moving the
  goalposts it can see; acceptance scenarios it cannot see, run by someone else, belong to the
  [factory around Kaizen](concepts/factory.md). The command reader is frozen rather than chased; the stops
  that hold are on the forge ([forge guide](guides/forge.md)): branch protection, a required review,
  `kaizen weakening scan` as a required check.
- **Not a factory.** Kaizen can be driven by one — headless phases, state that survives disposable
  worktrees, and [`kaizen evidence`](reference/cli.md#evidence---json---base-ref), a JSON contract
  (`kaizen.evidence/1`) that says whether a branch looks ready by Kaizen's standards
  ([headless guide](guides/headless.md)) — but it orchestrates nothing, hides no scenario and decides
  no merge.
- **Gates in Claude Code only.** Other agents get agent-skills' skills and the learnings as Markdown; the quality gate, the review record and the read-back need Claude Code's hooks.
- **Two sources.** agent-skills is maintained upstream; dojo syncs it by pull request, reviewed before
  it reaches users.

## How it is tested

Every script, hook and gate is covered by `node --test plugins/kaizen/tests/*.test.mjs` (unit, CLI,
gates, PR flow against a fake `gh`, documentation and diagram contracts), run in CI on Linux, macOS and
Windows. End-to-end evaluations drive the skills through a real `claude -p` session
(`node plugins/kaizen/evals/run.mjs`). The reviewer the review gate trusts is measured on its own
(`kaizen evals reviewer run`): on the nine cases shipped from dojo's history, the first run (Opus 5.5,
Claude Code 2.1.337, one run per case, $1.50) found 5 of the 6 bugs and raised 2.7 Critical/Required
findings per clean change — the noise is the number to watch.

## Sources

- [agent-skills — Addy Osmani](https://github.com/addyosmani/agent-skills) (MIT)
- [Compound Engineering — Every](https://github.com/EveryInc/compound-engineering-plugin) (MIT; Kaizen's learnings schema and PR follow-up derive from it)
- [GitHub Spec Kit](https://github.com/github/spec-kit)
- [DORA — State of AI-assisted Software Development 2025](https://dora.dev/research/2025/dora-report/)
- Anthropic, *The path to an AI-native SDLC*, December 2026 (the risk tiers: how much a person reads follows the risk)
