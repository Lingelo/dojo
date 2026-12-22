# Learnings

A learning is a lesson a future developer would otherwise pay for again. It lives in
`docs/learnings/<folder>/<slug>.md`, one per file, versioned with the code, and it **comes back by
itself**: Kaizen's hooks add it to Claude's context at the moments it matters.

![How learnings compound](../media/diagrams/learnings-loop.svg)

## The durability test

A learning only belongs if it carries reasoning the final code, tests, types and comments do not make
obvious, and whose loss would bring the problem back or redo a costly investigation:

> If this document disappeared, would someone reading the final code make the mistake again, or redo
> the same investigation?

Typically yes: a surprising root cause, an API or framework trap, what **did not** work and why, a
decision costly to reconstruct. Typically no: a typo, a fix the test and the commit message explain, a
description of what the code already says. `/kaizen:learn` applies the test and, when it fails, writes
nothing and says why.

## The format

Frontmatter validated by `node $K learnings validate` (contract:
[`references/learnings-schema.md`](../../references/learnings-schema.md)):

| Field | |
|---|---|
| `title`, `date` (YYYY-MM-DD), `module`, `component`, `severity` | required |
| `problem_type` | required; picks the track — **bug** (`build_error`, `test_failure`, `runtime_error`, `performance_issue`, `database_issue`, `security_issue`, `ui_bug`, `integration_issue`, `logic_error`) or **knowledge** (`best_practice`, `documentation_gap`, `workflow_issue`, `developer_experience`, `architecture_pattern`, `design_pattern`, `tooling_decision`, `convention`) |
| `symptoms` (1 to 5), `root_cause`, `resolution_type` | required on the bug track |
| `applies_when` (≤ 5) | knowledge track |
| `tags` (≤ 8) | words the next request will use |
| `files` | path globs the lesson is about (`src/exports/**`): editing a matching file brings it back |
| `retire_when` | for a lesson tied to a state **outside** the repo (an open upstream bug): the change that retires it and a check that runs without changing the repo |

Templates: [`learning-bug.md`](../../templates/learning-bug.md),
[`learning-knowledge.md`](../../templates/learning-knowledge.md).

## How they come back

No skill has to remember to search. `post-edit.mjs` (PostToolUse on file edits):

- **`SPEC.md`, `docs/SPEC.md`, a delta `SPEC-<change>.md`, Markdown under `spec/` (capability map, module
  specs), `tasks/plan.md` or `tasks/todo.md` written** → the learnings matching its
  headings (title and tags weigh 4, module and components 3, symptoms and root cause 2, body 1) are added
  to Claude's context, with the instruction to cite the ones that apply in `tasks/plan.md`. Once per
  version of the file.
- **A file a learning names in `files:` edited** → that learning is added to the context, once per
  session.

By hand: `node $K learnings search <words…>`.

## Candidates from the friction (`learn suggest`)

The lessons worth keeping are often where the work hurt. Since 1.7.0 Kaizen reads its own logs and
proposes **candidates** — never a learning written: only `/kaizen:learn` writes one, after the durability
test.

| Source | A candidate when | Supposed type |
|---|---|---|
| `quality` | the quality gate blocked twice or more on the **same failure** (the first failing line of the output, normalised: numbers, paths, times out — the `signature` logged with each block), or escalated to a stronger model | `test_failure`, `build_error`, `developer_experience` |
| `contract` | Claude tried to change a frozen contract file while building (`contract.asked`), per branch and file | `workflow_issue` |
| `weakening` | the no-weakening gate stopped a commit or a turn, per branch and kind of finding | `test_failure`, `workflow_issue` |
| `review` | a review had Critical or Required findings and the **next review of the branch had fewer**: the fix is proven by the second review | from the findings' words |
| `inbox` | a defect report a factory dropped in the inbox (below) | its `problem_type`, else from its words |

Each candidate carries a symptom, a supposed cause (always `supposed: …`), the evidence (the events, the
branch's commits since the first one), the files and whether the trouble was resolved (`true`: the checks
turned green after the blocks; `false`: the gate gave up at `gate.max_blocks` — the durability test fails
it, nothing proves the fix). `node $K learn suggest` lists them;
[`learn suggest --json`](../reference/cli.md#learn-suggest---json---since-90d) is the contract.
`status` proposes `/kaizen:learn` after the cycle's command while there are some, and `kaizen evidence` counts the
branch's (`learnings.candidates`).

`/kaizen:learn harvest` starts from that list. With a person, they choose which to capture. In a
**headless run with the gates pre-approved**, the skill applies the durability test to each, writes only
the survivors, and says why the others were dropped. Either way each candidate is closed with
`node $K learn decide <id> --outcome written --learning <path>` or `--outcome dropped --reason "…"`
(`learn-candidates.json`): it is not proposed again.

### The inbox: what a factory saw

A factory that runs hidden acceptance scenarios knows things the agent must not: **which scenario** failed.
What it may say is **what a user saw** — the symptom. It drops one Markdown file per defect in the inbox,
`<shared state>/inbox/*.md` (`node $K status --json` → `state.inbox`), written as a user would report it:

```markdown
---
title: Refunding an order leaves the stock unchanged
problem_type: logic_error
files: [src/refunds/**]
branch: feat/SHOP-12-refunds
---
After refunding order 1042, the product page still shows 0 in stock. Expected 1.
```

Every field is optional but the text. A report that reads like a test scenario (`Scenario:`, or two of
`Given` / `When` / `Then`) is **skipped**, not read — the scenarios stay hidden from the generator — and
`learn suggest` says so. Claude cannot write the inbox (a protected state folder): only the factory, from
outside the session. Kaizen never deletes a report; the factory does, once it is decided.

## Read, applied, never cited

`/kaizen:metrics` (`kaizen_loop`) counts a learning as **read** when a plan touched in the window cites it
(`SPEC.md`, `tasks/`), **applied** when a commit message on the default branch
cites it, and lists those **never cited** — candidates for `/kaizen:learn prune`. A learning nobody reads
back closes no loop.

## Pruning

`/kaizen:learn prune` checks each candidate against the current code — paths and symbols still there,
`retire_when` met, the same lesson elsewhere — and decides with the evidence: keep, update, merge,
replace or delete. It asks before deleting or merging and never touches product code.
