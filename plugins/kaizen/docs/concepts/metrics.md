# Metrics: what is measured, and how

[`/kaizen:metrics`](../guides/metrics.md) answers "are we really improving?". This page documents
**exactly** how each number is computed by `node $K metrics [--since 90d] [--no-github]`
(`scripts/metrics.mjs`), so you know what to trust. Every indicator carries its method in the output.

These indicators measure a **delivery system**, never people.

## The output

```
window       since, days, from, default_branch
changes      changes on the default branch in the window
throughput   deployment_frequency_per_week, lead_time_hours_median, rework_rate (+ each *_method)
instability  change_failure_rate, time_to_restore_hours_median (+ each *_method)
by_risk      exploration, routine, critical, unknown: changes, deployment_frequency_per_week,
             rework_rate, change_failure_rate, friction_events; method
cost_per_change  changes, matched, unmatched_share, usd_median, usd_p90, by_kind, top, unit,
             method, reason                                                    (1.7.0)
waits        pr_to_first_review_hours_median, review_to_merge_hours_median, prs, reviewed_prs,
             ci_queue_minutes_median, ci_jobs, method, reason                  (1.7.0)
batch_size   lines_median, lines_p90, over_limit_share, max_lines, source
kaizen_loop  learnings_total, learnings_new, plans_touched, learnings_cited_by_plans,
             learnings_applied_in_commits, learning_reuse_rate, learning_reuse_method,
             learnings_never_cited, learnings_never_cited_sample
friction     events, push (+ critical_confirm, critical_refused, exploration_unreviewed), reviews_recorded, quality, secrets, contract, weakening, other_refusals,
             unreadable, method                                                        (null: no event)
work_items   items, by_kind, top, unattributed_share, method                           (null: no ledger)
```

A section with nothing to read is `null`, an indicator that cannot be computed is `null` with its
`*_method` saying why — never `0`.

## Window

`--since` takes `30d`, `12w` or `6m` (a month counts 30 days); default `90d`. Changes are read on the
default branch (`origin/<branch>` if it exists), first-parent history, up to 1,000 commits.

## Delivery (DORA, approximated)

Kaizen does not deploy: the DORA indicators are **approximations** from the default branch and GitHub.
Each comes with its `*_method`.

| Indicator | Approximation |
|---|---|
| `deployment_frequency_per_week` | changes (first-parent commits) on the default branch / weeks |
| `lead_time_hours_median` | median *PR opened → merged* from GitHub (`gh pr list --state merged`, up to 300), otherwise *first commit of the merged branch → merge* from git, otherwise unavailable (squash merges without GitHub access) |
| `rework_rate` | share of changes whose subject starts with `fix`, `hotfix`, `revert` (or `Revert "`) |
| `change_failure_rate` | non-fix changes followed within 7 days by a fix or revert touching one of the same files |
| `time_to_restore_hours_median` | unavailable: Kaizen records no deployment nor incident |

## Per risk tier (`by_risk`)

The same delivery numbers, split by [risk tier](gates.md#risk-tiers): a dial set by the risk of the
work only pays if the cheap tier ships faster without failing more, and the critical one fails less.

| Indicator, per tier | Computed as |
|---|---|
| `changes` | changes of the window in that tier |
| `deployment_frequency_per_week` | those changes / weeks |
| `rework_rate` | share of fix / hotfix / revert changes among them (`null`: no change) |
| `change_failure_rate` | non-fix changes of the tier followed within 7 days by a fix or revert on the same files (`null`: no non-fix change) |
| `friction_events` | friction events of the window logged with that tier |

A change's tier is the highest `Risk:` line among the spec files it touches (`SPEC-<change>.md`, `spec/`
— an invalid value counts as `critical`, as the gates apply it), else the one of `SPEC.md` (or
`docs/SPEC.md`) at that commit, else `unknown` — never `risk.default` guessed afterwards. A friction event
carries the tier in effect when the gate stopped (1.6.0 and later); older events count as `unknown`. A
fix counts in the tier in effect when it landed, not in the tier of the change it repairs.

Known limit: a squash merge keeps the spec file's tier only if the spec landed in the same commit; a
branch whose spec was merged earlier falls back to `SPEC.md`'s tier or `unknown`.

## Batch size

Median and 90th percentile of lines changed (additions + deletions) per change (`lines_median`,
`lines_p90`) — from GitHub PRs when available, otherwise from the git diffstat (`source`) — and the share
above `pr.max_lines` (`over_limit_share`, the limit itself in `max_lines`).
DORA 2025 calls small batches the first lever; this is where AI-sized PRs show.

## Kaizen loop (`kaizen_loop`)

| Indicator | Computed as |
|---|---|
| `learnings_total`, `learnings_new` | learnings in `docs/learnings/`, and those dated in the window |
| `plans_touched` | plans changed in the window: `SPEC.md`, `docs/SPEC.md`, delta `SPEC-<change>.md`, Markdown under `spec/`, `tasks/plan.md`, `tasks/todo.md` |
| `learnings_cited_by_plans` | distinct `learnings/….md` paths those plans cite — **read** |
| `learnings_applied_in_commits` | distinct paths cited by commit messages on the default branch in the window — **applied** |
| `learning_reuse_rate` | (read ∪ applied) / total learnings |
| `learnings_never_cited` (+ `learnings_never_cited_sample`, 10 paths) | learnings older than the window cited by no plan nor commit message (last 5,000): candidates for `/kaizen:learn prune` |

A learning written but never cited means the loop does not close:
[Troubleshooting](../troubleshooting.md#the-learnings-are-not-reused).

## Friction (`friction`)

Every time a guard rail stops the work — push stopped, quality gate block, secret refused, contract
edit or weakening commit stopped, state write refused — the hook appends an event to `friction.jsonl`, and so does what lifts it (review
recorded, push confirmed by you). Logging never changes a decision. The log is shared by every worktree of
the clone (under `.git/`, [where the state lives](../reference/state-and-files.md#where-the-state-lives)) and
each event carries its branch: friction from a removed worktree still counts, and
[`kaizen evidence`](../reference/cli.md#evidence---json---base-ref) reads one branch's.

| Indicator | Meaning |
|---|---|
| `push.stopped`, `push.by_reason` | pushes stopped for a review (Claude asked you), and why |
| `push.pushed_without_review` | the ones you chose to push without a review, in Claude Code's prompt |
| `push.unblocked_median_minutes`, `push.still_waiting` | first stop on a branch → next review on it; branches still waiting in the window |
| `push.skip_share` | pushes without a review / (reviews + those): a rising share means the review is felt as a tax |
| `push.critical_confirm`, `push.critical_refused`, `push.exploration_unreviewed` | [risk tiers](gates.md#risk-tiers): reviewed pushes of `critical` work put to the person, the same refused in bypass mode (nobody to ask), `exploration` pushes let out without a review under the larger ceiling |
| `reviews_recorded` | reviews Kaizen recorded |
| `quality.blocked`, `quality.released`, `quality.escalated`, `quality.by_check` | turns the quality gate stopped, gates released after `max_blocks`, gates that asked for an Opus subagent ([`models.escalate_after`](../reference/configuration.md#models)), the checks that block most |
| `secrets.refused`, `secrets.no_verify` | commits refused for a secret, `--no-verify` attempts |
| `contract.asked`, `contract.by_contract` | edits of the [frozen contract](gates.md#the-frozen-contract) stopped while building (Claude asked you), by file kind (`spec`, `tasks`, `constraints`, `frozen`, and `config` for a loosening of `.kaizen/config*.json`) |
| `contract.confirm_asked`, `contract.refused` | the same change retried: Claude Code's prompt reached you; refused in bypass mode |
| `weakening.asked`, `weakening.stop_blocked`, `weakening.by_kind` | commits stopped and turns blocked for [weakening verification](gates.md#no-weakening), by kind (`test_disabled`, `assertions_removed`…) |
| `weakening.separate` | commits stopped because the same command rewrote an analysed file first (asked to commit apart) — often: a habit to change, not a weakening |
| `weakening.confirm_asked`, `weakening.refused` | the same commit retried: Claude Code's prompt reached you; refused in bypass mode |
| `other_refusals` | direct writes to Kaizen's gate state refused (`state`) |
| `unreadable` | Bash commands a gate could not read within 3 s, blocked rather than let through ([fail-closed](gates.md#gates-and-hooks)), by gate (`secrets`, `weakening`, `push`, `state`, `contract`) — ordinary commands never reach it |
| `events` | every event of the window, all gates together |

The question it answers: **are the gates catching real problems, or taxing the work?**

## Cost (`work_items`, `kaizen cost`)

A second Stop hook (`ledger-hook.mjs`) charges every turn's new tokens — main session and subagents,
read from the transcripts by byte offset so a turn is never counted twice — to its **work item**, first
match wins:

1. the Jira key of the branch (`feat/PROJ-123-…` → `PROJ-123`);
2. otherwise `branch:<name>`;
3. on the default branch, `unattributed` — never a guess.

Its kind (feature, fix, refactor…) comes from the branch prefix, its title from `SPEC.md`.

Each line of `ledger.jsonl` (shared by every worktree of the clone, like the friction log) keeps the tokens per model family (`fable`, `opus`, `sonnet`,
`haiku`) and per token type: input, cache write (and the part written for one hour), cache read, output.
The cost is each type at its own price — Anthropic's API list prices in $, overridable with
[`cost.prices`](../reference/configuration.md#cost). Pricing every token alike would make the cost a count
of context read again: a session's cache reads are most of its tokens but, at 1/100 of an output token on
Opus and Sonnet 5.5, a small part of its cost. On a subscription, read the $ as relative usage between
items and models, not as a bill. Each item gives `cost`, `unit` (`$`), `cost_by_model`, `cost_by_type`
and `priced_share` (tokens of a family with no price, or from transcripts without a model, are not
priced). The deprecated `review.cost_weights`, when set, keeps the former relative units and says so.
`metrics` reports, in `work_items`: the number of `items`, the median cost per kind in `by_kind`
(feature, fix, refactor… from the branch prefix), the five most expensive in `top` (item, kind, title,
cost, tokens, sessions) and the share of tokens nobody could attribute (`unattributed_share`); `node $K cost <item>` gives one item, end to end — spec, plan, build, review, PR
follow-up.

The ledger is **local to the machine**: two developers each see their own share.

## Cost per merged change (`cost_per_change`)

`work_items` says what each piece of work cost; `cost_per_change` says what **what shipped** cost: each
change that reached the default branch in the window, matched to its work item in the ledger, first match
wins:

1. a Jira key in the change's subject (`feat(SHOP-9): …`);
2. the branch its merge names (`Merge pull request #12 from owner/feat/SHOP-9-totals`,
   `Merge branch 'feat/x'`) — its Jira key, else `branch:<name>`;
3. for a squash merge, the head branch of the GitHub PR whose merge commit it is (needs GitHub).

A change's cost is its item's **whole** cost in the ledger, turns before the window included (an item
merged in several changes counts for each). `usd_median`, `usd_p90` over the matched changes, `by_kind`
(`{ changes, usd_median }` per kind of the branch prefix, else of the subject's type), `top` (the five most
expensive: sha, subject, item, kind, cost), `unmatched_share` (changes no item matched — a direct commit
on `main`, a branch without a key that was squashed without GitHub access, work from another machine).
Every value is `null` with its `reason` when there is no ledger, no change in the window, or no change
matched. Same limit as the ledger: only this machine's tokens.

## Waiting times (`waits`)

Where a change waits rather than gets worked on — from GitHub only (`gh`), over the PRs merged in the
window:

| Indicator | Computed as |
|---|---|
| `pr_to_first_review_hours_median` | PR opened → its first review by **another account** than its author (bots count). Kaizen's own review runs before the push, so before the PR: it is never a "first review" here |
| `review_to_merge_hours_median` | the last review before the merge → the merge |
| `prs`, `reviewed_prs` | merged PRs read, and those with such a review |
| `ci_queue_minutes_median`, `ci_jobs` | GitHub Actions jobs, *created → started*, over the 10 latest completed runs of the window (11 API calls at most) |

With `--no-github`, without `gh` or its authentication, outside GitHub, or with no merged PR, the values
are `null` and `reason` says which; a CI other than GitHub Actions gives `ci_queue_minutes_median: null`
(`ci: GitHub Actions API unavailable`). The GitHub fields read (`reviews`, `author`, `mergeCommit`,
`headRefName`, the Actions runs and jobs) are those `gh` documents; the tests run them against a fake `gh`.

## The reviewer, measured (`evals reviewer`)

A gate is only as good as the reviewer behind it, and a model change, a persona edit or a new review rule
can make it miss what it used to catch. `node $K evals reviewer run` runs `kaizen:code-reviewer` — the
persona the review gate trusts, launched as `claude -p --agent kaizen:code-reviewer` with read-only tools —
on **cases whose answer is known**:

- **bug cases**: a diff that brings back a real past bug (a `fix:` commit reversed), with the files and
  the words a correct finding names (`expect.files`, `expect.terms`: groups of synonyms, each group needed)
  and the lowest severity that counts (`required` by default);
- **clean cases**: a diff of a change nothing had to fix afterwards — any Critical or Required finding on
  it is noise.

| Number | Computed as |
|---|---|
| `recall` | bug runs where a Critical/Required finding names an expected file **and** a term of every group |
| `noise` | Critical/Required findings per clean run |
| `false_positive_rate` | clean runs with at least one |
| `cost_usd` | from each run's `total_cost_usd` |

The score is deterministic (it reads the review's sections and `Critical:`/`Required:` lines). With `--judge
<model>`, a second model also reads each bug case's review and its answer **prevails** when it is readable
(`judge`: `FOUND n`, `MISSED`); the deterministic score stays in `found_by_terms`, and stands alone when the
answer is `unreadable`. A judged run and a plain one do not measure the same thing: compare like with like. `--repeat n` runs each case n times — a
reviewer is not deterministic, one run proves little. The results (`kaizen.reviewer-eval/1`) carry the
model, the effort, the Claude Code version and a hash of the persona, so two runs say what changed between
them; `evals reviewer compare before.json after.json` lists the regressions (exit 1 on one).

**When to run it**: after a change of model (`PERSONA_RUNTIME`, a new Claude), of the persona (an
agent-skills sync that touches `code-reviewer.md`), or of a review rule — and keep the previous results
to compare with. Never in CI: each run is real model calls (about $1.50 for the nine cases Kaizen ships,
measured once with Opus 5.5).

The cases Kaizen ships (`evals/reviewer/cases/`) come from this repository's history: six bugs, three clean
changes. Your project's own: `node $K evals reviewer build-from-repo` drafts them from your `fix:`/`revert`
commits, your bug-track learnings and your clean changes into `.kaizen/evals/reviewer/` — drafts a person
curates (the description, the expected files and terms) before `run --cases .kaizen/evals/reviewer`.
Known limits: a reviewed diff without its repository misses what only the surrounding code shows (`--repo`
gives it the repository at the case's commit); a clean case may hold a real problem nobody fixed — read
the noise before trusting it; nine cases measure a trend, not a rate to two digits.

## Reading honestly

- Reported limits: shallow clones (`--depth`), squash merges without GitHub access, fewer than 10
  changes in the window (no trend).
- `--no-github` skips the `gh` calls (lead time and batch size fall back to git).
- `/kaizen:metrics` keeps the report to 30 lines: 2 or 3 findings, 1 to 3 actions pointing to a command.
  `/kaizen:metrics 12w compare` compares with the previous window.
