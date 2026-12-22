# Kaizen documentation

Documentation for the plugin's **users**. The instructions Claude follows live in
`skills/<skill>/SKILL.md` and `commands/<command>.md`; they are authoritative for the exact behavior, but
they are not written to be read by a human.

Each thing is described once: a **guide** says when and how to use a skill, a **concept** page explains a
mechanism, the **reference** lists every command, key and file. A guide links to the concept page
instead of repeating it.

Kaizen is the engine around [agent-skills](https://github.com/addyosmani/agent-skills): the workflow
commands (`/kaizen:spec`, `/kaizen:plan`, `/kaizen:build`…) are agent-skills', embedded in Kaizen and
documented in `agent-skills/` (its README and `docs/`). This documentation covers what Kaizen adds.

## Where to start

| I want to… | Read |
|---|---|
| Install Kaizen and ship a first feature | [Getting started](getting-started.md) |
| Know which command to run, right now | `/kaizen:setup` ([guide](guides/setup.md)) |
| See Kaizen in one minute | [The presentation video](../../../media/kaizen/kaizen-presentation.mp4) |
| Understand what Kaizen adds to agent-skills | [Kaizen around agent-skills](concepts/the-loop.md) |
| See every feature, and how to turn it on or off | [Features](features.md) |
| Find where a file lives | [State and files](reference/state-and-files.md) |
| Tune Kaizen for my project | [Configuration](reference/configuration.md) |
| Get unstuck | [Troubleshooting](troubleshooting.md) |
| Compare Kaizen with other AI SDLCs | [Positioning](positioning.md) |
| Run agents unattended, with hidden scenarios and a separate evaluator | [Kaizen inside a software factory](concepts/factory.md) |
| Drive Kaizen from a script (`claude -p`), and know whether a branch is ready | [Headless](guides/headless.md) |
| Make the stops hold whatever the agent does: branch protection, CI checks, code owners | [The stops at the forge](guides/forge.md) |
| Know whether the reviewer still catches real bugs after a model change | [The reviewer, measured](concepts/metrics.md#the-reviewer-measured-evals-reviewer) |

## Guides

- [setup](guides/setup.md) — Kaizen in a repository, and where it stands
- [learn](guides/learn.md) — capture, harvest and prune learnings
- [metrics](guides/metrics.md) — delivery, learnings reuse, friction and cost
- [watch](guides/watch.md) — drive a pull request to "looks ready"
- [headless](guides/headless.md) — drive the whole flow from an orchestrator (`claude -p`), check
  `kaizen evidence` before the PR
- [forge](guides/forge.md) — branch protection, required review, `weakening scan` in GitHub Actions and
  GitLab CI, the evidence as a check, code owners for critical work

## How it works

- [Features](features.md) — everything Kaizen adds, when it runs, how to turn it off
- [Kaizen around agent-skills](concepts/the-loop.md) — who does what, the commands, the loop, models per phase
- [Gates and hooks](concepts/gates.md) — quality gate, review before push, secrets, model hooks, doctor,
  the freeze policy
- [Learnings](concepts/learnings.md) — the format, the durability test, how they come back, the
  candidates from the friction and the inbox
- [Metrics](concepts/metrics.md) — every number and how it is computed, the cost per merged change,
  waiting times, the reviewer measured
- [Kaizen inside a software factory](concepts/factory.md) — unattended agents, one lead, hidden scenarios,
  a separate evaluator: where Kaizen stops and what goes around it

## Reference

- [CLI](reference/cli.md) — every `kaizen.mjs` command
- [Configuration](reference/configuration.md) — every key of `.kaizen/config.json`
- [State and files](reference/state-and-files.md) — where the workflow files live, what Kaizen writes, and for how long

## Also

- [Troubleshooting](troubleshooting.md)
- [Positioning](positioning.md)
- [Changelog](../CHANGELOG.md)
