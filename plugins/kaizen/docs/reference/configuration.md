# Configuration

Kaizen is configured per repository, in two JSON files:

| File | Versioned? | Role |
|---|---|---|
| `.kaizen/config.json` | yes | team settings |
| `.kaizen/config.local.json` | no (git-ignored by `init`) | personal overrides, key by key |

`config.local.json` wins over `config.json`, **except for `docs_root`**: where documents live is a team
decision, only read from `config.json`.

See the effective configuration: `node $K config`. Create the file: `/kaizen:setup` or `node $K init`.
agent-skills has no configuration of its own: its quality bar is `CONSTRAINTS.md` (`/kaizen:constraints`).

These files configure the gates that check Claude's work, so a change **Claude** makes that loosens a
gate — one turned off, a path ignored, a frozen glob removed, a `verify` command changed, invalid JSON —
stops once and asks you, like the frozen contract ([the list](../concepts/gates.md#the-frozen-contract)).
Your own edits are never checked.

## Full example

```json
{
  "docs_root": "docs",
  "language": "auto",
  "verify": {
    "test": "pnpm vitest run",
    "lint": "pnpm eslint .",
    "typecheck": "pnpm tsc --noEmit",
    "audit": "pnpm audit --audit-level high"
  },
  "gate": {
    "enabled": true, "max_blocks": 3, "timeout_seconds": 600, "budget_seconds": 840, "max_age_hours": 24,
    "targeted": { "test": "pnpm vitest related --run {files}", "lint": "pnpm eslint {files}" }
  },
  "review": { "require_before_push": true, "max_unreviewed_lines": 80 },
  "secrets": { "scan": true, "ignore": ["test/fixtures/**"] },
  "contract": { "enabled": true, "frozen": ["tests/acceptance/**"] },
  "weakening": { "enabled": true, "tests": ["qa/**/*.js"], "ci": ["ci/*.yml"], "ignore": ["legacy/**"] },
  "pr": { "max_lines": 400, "ignore": ["*.lock", "pnpm-lock.yaml", "dist/**", "*.snap"] },
  "cost": { "prices": { "opus": { "output": 20 } } },
  "models": {
    "enabled": true, "design": "opus", "build": "sonnet", "review": "opus",
    "effort": { "design": "medium", "plan": "high", "build": "medium", "watch": "low", "learn": "low", "metrics": "low", "review": "medium", "security": "high" },
    "escalate_after": 2, "escalate_to": "opus", "escalate_effort": "high", "build_fork": false
  },
  "risk": { "default": "routine", "exploration_factor": 5, "hints": ["(^|/)auth/", "payment|billing"] }
}
```

Every key is optional; a missing key takes its default.

## The keys

### `docs_root`

Default: `"docs"`. Root folder of Kaizen's deliverables: `learnings/` and `metrics/` live under it. The
path must be relative, stay inside the repository, and not be `.git`; an invalid value is **refused**,
never silently replaced. Change it if `docs/` is already a published documentation site (`"engineering"`).
agent-skills' files (`SPEC.md`, `tasks/`) do not move with it.

### `language`

Default: `"auto"`, the language of the conversation. Skills are written in English but always talk to
you in your language; `language` sets the language of the **deliverables** Kaizen writes (learnings, PR
replies) — `"en"`, `"fr"` or any other — for the whole team. Frontmatter keys stay in English.

### `verify`

Default: `{}`, i.e. what `node $K detect` finds. The commands the [quality gate](../concepts/gates.md#the-quality-gate)
and `kaizen verify` run, by name: `test`, `lint`, `typecheck`, and `audit` (dependency audit, run only
with `verify --only audit`). Any other name is run too. Set them when detection is wrong; an empty
`verify` with nothing detected leaves the gate nothing to run (`doctor` warns).

### `gate`

The quality gate (Stop hook). It turns itself on when a session edits a code file.

| Key | Default | Role |
|---|---|---|
| `gate.enabled` | `true` | `false` turns the quality gate off for the repository |
| `gate.max_blocks` | `3` | turns blocked in a row before the gate lets the turn end and turns off (Claude must say what is red) |
| `gate.timeout_seconds` | `600` | limit per command; its whole process tree is killed beyond |
| `gate.budget_seconds` | `840` | limit for all the checks of one Stop, under Claude Code's hook timeout |
| `gate.max_age_hours` | `24` | a gate older than this expires |
| `gate.targeted` | `{}` | per check, a command run on the files the branch touches only, `{files}` replaced by them — for slow suites |

### `review`

| Key | Default | Role |
|---|---|---|
| `review.require_before_push` | `true` | `true`: an unreviewed push — no review recorded, or one whose verdict could not be read (`unread`) — is stopped once, Claude asks you, and you can push without a review by confirming in Claude Code's prompt; `false`: no check |
| `review.max_unreviewed_lines` | `80` | lines changed since the last review beyond which the push needs a new one |
| `review.cost_weights` | `{}` | **deprecated**, see [`cost`](#cost): one relative weight per model family, every token type alike. Still honoured while `cost.prices` is empty — `kaizen cost` and metrics then count in relative units (former defaults `haiku` 1, `sonnet` 3, `opus` 5) and say it is deprecated |

### `secrets`

| Key | Default | Role |
|---|---|---|
| `secrets.scan` | `true` | the secret gate before every `git commit` Claude makes; `false` turns it off |
| `secrets.ignore` | `[]` | path globs never scanned (fixtures with fake keys) |

### `contract`

The [frozen contract](../concepts/gates.md#the-frozen-contract): while building, the spec's success
criteria, the tasks' acceptance criteria and `CONSTRAINTS.md` are not changed without you.

| Key | Default | Role |
|---|---|---|
| `contract.enabled` | `true` | `false` turns the gate off for the repository (`doctor` says so) |
| `contract.frozen` | `[]` | path globs frozen **whole** while building, on top of agent-skills' files: acceptance tests, golden files, a contract test suite (`["tests/acceptance/**", "fixtures/golden/**"]`) |

Which files carry criteria is agent-skills' convention (`SPEC.md`, `docs/SPEC.md`, `SPEC-<change>.md`,
`spec/**/*.md`, `tasks/**/*.md`, `CONSTRAINTS.md`), not a setting. When it is open: `/kaizen:spec`,
`/kaizen:plan`, `/kaizen:constraints` typed by you, or `node $K contract open` from a terminal.

### `weakening`

[No weakening](../concepts/gates.md#no-weakening): a commit, or a turn, that weakens verification is
stopped once.

| Key | Default | Role |
|---|---|---|
| `weakening.enabled` | `true` | `false` turns the gate off for the repository, commit and Stop (`doctor` says so) |
| `weakening.tests` | `[]` | path globs read as test files, on top of the built-in patterns (`tests/`, `*.test.*`, `*_test.go`, `*Test.java`…) |
| `weakening.ci` | `[]` | path globs read as CI configuration, on top of GitHub Actions, GitLab CI, CircleCI, Azure Pipelines, Jenkins, Bitbucket, Buildkite, Travis, Woodpecker |
| `weakening.ignore` | `[]` | path globs never analysed (a legacy suite being retired, test helpers the patterns misread) |

The same analysis in CI: `node $K weakening scan --base origin/main`, with this configuration.

### `pr`

| Key | Default | Role |
|---|---|---|
| `pr.max_lines` | `400` | batch size threshold reported by `metrics` (`over_limit_share`) |
| `pr.ignore` | lockfiles, `*.min.*`, `*.snap`, `*.generated.*`, `dist/**`, `vendor/**` | files not counted in batch size |

### `cost`

| Key | Default | Role |
|---|---|---|
| `cost.prices` | `{}` | $ per million tokens, per model family (`fable`, `opus`, `sonnet`, `haiku`, or another family name) and token type (`input`, `cache_write` for a 5-minute cache write, `cache_write_1h`, `cache_read`, `output`), for `kaizen cost` and metrics; each value overrides one of the built-in list prices |

The built-in prices are Anthropic's API list prices (Fable 5.2, Opus 5.5, Sonnet 5.5, Haiku 5.5 up to
100K tokens of prompt — [pricing](https://platform.claude.com/docs/en/about-claude/pricing)), in
`scripts/ledger.mjs`. Override them for another provider or a negotiated price; a family with no price
is not counted (`priced_share`). How the cost is computed: [Cost](../concepts/metrics.md#cost-work_items-kaizen-cost).

### `models`

Which model and effort each phase of the cycle runs on — advice, never imposed: the session model stays
yours (`claude --model`, `/model`). The split, why one session per phase, `/kaizen:build-fork`, and what
to measure before turning it on: [Models per phase](../concepts/the-loop.md#models-per-phase). The
personas' models and efforts (`kaizen:code-reviewer` Opus `medium`, `kaizen:security-auditor` Opus
`high`, `kaizen:test-engineer` Sonnet `medium`, `kaizen:web-performance-auditor` Sonnet `low`,
`kaizen:accessibility-auditor` Opus `medium`) are in their definitions and do not depend on this key.

| Key | Default | Role |
|---|---|---|
| `models.enabled` | `false` | the switch: `true` turns on the recommendations below, the warning when `/kaizen:build` starts on another model, and the quality gate's escalation; `false` leaves Kaizen silent about models |
| `models.design` | `"opus"` | model to open `/kaizen:ideate`, `spec`, `plan`, `adr`, `doubt`, `migrate`, `constraints` on |
| `models.build` | `"sonnet"` | model to open `/kaizen:build`, `build-fork`, `test`, `code-simplify`, `webperf`, `a11y`, `debug`, `watch`, `learn`, `metrics` on; `/kaizen:build` started on another model family is warned about |
| `models.review` | `"opus"` | model to open `/kaizen:review`, `security`, `ship` on |
| `models.effort` | `{ "design": "medium", "plan": "high", "build": "medium", "watch": "low", "learn": "low", "metrics": "low", "review": "medium", "security": "high" }` | effort level by command name (`plan`, `security`…) or by phase (`design`, `build`, `review`), the command first; none → the model's default. Merged key by key: setting one keeps the others |
| `models.escalate_after` | `2` | from this quality gate block on, the report asks Claude for a subagent on `escalate_to` to find the root cause (or `/advisor`), and the first one is logged as `escalated` in `friction.jsonl` |
| `models.escalate_to` | `"opus"` | model of that subagent (the Agent tool's `model` parameter: an alias) |
| `models.escalate_effort` | `"high"` | its effort (the Agent tool's `effort` parameter, Claude Code ≥ 2.1.292; ignored before) |
| `models.build_fork` | `false` | `true` allows `/kaizen:build-fork` (one task forked on a Sonnet agent), whether `enabled` is on or not, and with `enabled` `status` offers it; `false`: the command is refused with how to turn it on |

Values are Claude Code model aliases (`opus`, `sonnet`) or full model IDs (`claude-sonnet-5-5`), and
effort levels `low`, `medium`, `high`, `xhigh`, `max` — available levels depend on the model; an
unsupported one runs at the highest level below it
([Claude Code: effort](https://code.claude.com/docs/en/model-config#adjust-effort-level)). With `enabled`,
`node $K status` (and `/kaizen:setup`) adds, under the next command, the session to open for it:
`in a fresh session: claude --model sonnet --effort medium`; with `build_fork` too, `or in this session:
/kaizen:build-fork`. For documentation or a mechanical refactor, `/effort low` before `/kaizen:build` is
enough.

### `risk`

[Risk tiers](../concepts/gates.md#risk-tiers): how much human reading a change needs. The tier is the
spec's decision — a `Risk: exploration | routine | critical` line in the header of the spec in effect —
and this key only covers a spec without one (or no spec at all).

| Key | Default | Role |
|---|---|---|
| `risk.default` | `"routine"` | the tier of a spec with no `Risk:` line, and of a repository with no spec; a value that is no tier is read as `routine` |
| `risk.exploration_factor` | `5` | at `exploration`, the push needs no review while the branch's unreviewed lines stay within `review.max_unreviewed_lines` × this factor (80 × 5 = 400 by default) |
| `risk.hints` | authentication, passwords and secrets, cryptography and keys, payment, personal data | case-insensitive regular expressions tested on repository-relative paths: when the tier is not `critical` and the branch changes a matching file, `status` warns and Claude is reminded once per session and file — never a reclassification. An invalid expression is skipped |

The defaults, in `scripts/lib.mjs`, match `auth/`, `login.ts`, `password`, `credentials.json`, `secrets.mjs`,
`crypto`, `jwt/`, `payment`, `billing`, `checkout`, `refund`, `pii/`, `gdpr`… but not `author.js`. Set your
own list to replace them (`"hints": [...]` replaces the whole list; keep the defaults you want). A change
**Claude** makes that lowers `risk.default`, raises `risk.exploration_factor` or removes a hint is a
loosening: stopped once, then your call. No tier turns off the secret scan, no-weakening, the frozen
contract or the quality gate.

### `state`

Where the **shared** state (friction log, cost ledger, heartbeat, PR follow-up) and the **per-branch**
state (recorded review, push offer, last quality-gate result) live. By default, under git's common
directory (`.git/kaizen/state/`), so it survives the removal of a worktree; the per-checkout session state
never moves ([State and files](state-and-files.md#where-the-state-lives)).

| Key | Default | Role |
|---|---|---|
| `state.dir` | `null` | a folder of your own, used as is: absolute, `~/…`, or relative to the main clone's root (a bare clone's git folder; never a worktree). For a factory whose clones are themselves disposable. Best in `config.local.json` (a path is a machine's) |

The environment variable `KAIZEN_STATE_DIR` does the same for every repository on the machine, one
sub-folder per repository (named after its `origin` URL — `github.com-acme-shop` — or, without one, the main clone's
folder name and a hash of its place); `state.dir` wins over it. Set it in the environment of the process
that starts Claude Code and runs `node $K` (the orchestrator, a shell profile), the same for both. A change of `state.dir` that **Claude** makes is a loosening (the
gates read their records from that folder): stopped once, then your call.
