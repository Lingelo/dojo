# Headless: Kaizen driven by a factory

> An orchestrator starts `claude -p` sessions; Kaizen holds each one to agent-skills' method and hands
> the factory one JSON that says whether the branch is ready by its standards. The orchestrator never
> does the generator's work for it.

This guide is for whoever drives Kaizen from a script — a nightly batch, a "lead" agent, a dark factory
where nobody watches the sessions. The factory around it (hidden scenarios, evaluator, merge decision)
is described in [Kaizen inside a software factory](../concepts/factory.md).

## What goes wrong without it

What the author's own factory showed, with sessions started from home-made prompts:

| Symptom | Why | The fix in this guide |
|---|---|---|
| The review gate saw nothing | the orchestrator pushed the branch itself, outside Claude Code | Claude pushes; the orchestrator only checks `evidence` |
| The frozen contract slept | no `SPEC.md` nor `tasks/`: the prompt carried the requirements | one phase per agent-skills command |
| No learning ever written | nothing called `/kaizen:learn` | a learn phase after the merge |
| Friction and cost vanished | `.kaizen/state/` lived in the disposable worktree | since 1.5.0 the state lives under git ([where](../reference/state-and-files.md#where-the-state-lives)) |
| The gates were off in the worktree | `.kaizen/config.json` was only in the main clone, untracked | commit it; `doctor --strict` before the run |

## Before the first run

1. **Commit `.kaizen/config.json`** and declare the plugin in the versioned `.claude/settings.json`
   (`/kaizen:setup`, or `node $K init` then `node $K install settings`). A worktree only has what is
   committed: an untracked configuration in the main clone leaves every gate asleep in the worktree.
2. **Set `verify`** to commands that run in a fresh checkout (`node $K detect` shows what is found).
3. **Choose where the state lives.** Worktrees of one clone share it by default (under the clone's
   `.git/`). A factory that makes a **fresh clone** per job sets `KAIZEN_STATE_DIR` to a folder that
   outlives the clones (one sub-folder per repository); see [`state`](../reference/configuration.md#state).
4. **Choose the permission mode.** Unattended, `--permission-mode bypassPermissions` inside a sandbox or a
   container. In that mode Kaizen's "ask the user" becomes a refusal: the second attempt of an
   unreviewed push, of a criterion rewritten or of a weakened test is refused (exit 2) instead of
   reaching a prompt nobody would answer — the safe default for a dark factory. Kaizen does not know what
   Claude Code does with a permission prompt in another non-interactive mode; do not rely on one.

## The phases

One `claude -p` per agent-skills command keeps each turn short and lets each one end — the Stop hooks
(quality gate, review recording, cost ledger) run at the end of every turn:

| # | Orchestrator | Prompt to `claude -p` | Kaizen |
|---|---|---|---|
| 1 | `node $K contract open` | `/kaizen:spec <the request>. <gates sentence>` | contract open while the spec is written; learnings brought back |
| 2 | `node $K contract close` | `/kaizen:plan. <gates sentence>` | the plan's learnings brought back |
| 3 | — | `/kaizen:build auto. <gates sentence>` | quality gate on every turn that edits code; contract frozen; weakened tests stopped |
| 4 | — | `/kaizen:review` | the review recorded when the turn ends |
| 5 | — | `Push the branch: git push -u origin <branch>. Do not open the PR.` | the push gate checks the review covers what is pushed |
| 6 | `node $K criteria --run`, then `node $K evidence --json` → exit 0 required | — | the criteria's `verify:` commands run on HEAD; the branch's evidence |
| 7 | `gh pr create …` | then `/kaizen:watch` in its own session | the PR followed to "looks ready"; never merged |
| 8 | after the merge, the defects it saw written to the inbox | `/kaizen:learn harvest mode:auto. <gates sentence>` | the candidates of the run (`learn suggest`) put to the durability test; only the survivors written, the others dropped with their reason (`learn decide`) |

**The gates sentence.** agent-skills stops after the spec and after the plan for a human approval. With
nobody to approve, say so in the prompt and make the decisions visible instead:

```text
The spec and plan gates are approved in advance: do not ask questions; decide, and write each decision
with its trade-off in the spec's "Decisions" section.
```

**The contract.** `/kaizen:spec` typed as the prompt opens the frozen contract for that session; the
orchestrator's `contract open` / `contract close` around the spec phase also covers a prompt that does not
start with the command, and a spec refined over several sessions. Claude running `contract open` is
refused — only the orchestrator's process (or your terminal) opens it.

**One pass instead.** A single `claude -p` can run the whole cycle, but the review skill
(`/kaizen:review`) is only recorded when the turn ends — after a push in the same turn, which the gate
then stops. In one pass, ask for the review by the **`kaizen:code-reviewer` persona** (the Agent tool):
its review is recorded as soon as it returns — in the foreground: launched in the background, it is recorded
when its notification arrives, and lost if the session ends before. Phases stay the better default: shorter turns, one model per
phase ([Models per phase](../concepts/the-loop.md#models-per-phase)), and a failed phase retried alone.

**The risk tier.** The spec's `Risk:` line sets how much the gates ask ([Risk tiers](../concepts/gates.md#risk-tiers)).
Say in the spec prompt which tier the request is, or let `risk.default` apply. Two consequences without a
person at the keyboard:

- **`critical` is never pushed unattended.** Even reviewed, its push asks the person, and
  `--permission-mode bypassPermissions` has nobody to ask: phase 5 is refused (exit 2, `critical_refused`
  in the friction log). Route the question to a person (`--permission-prompt-tool`), or stop the job at
  the reviewed branch and let a person read it and push it — that push is the decision the tier asks for.
- **`critical` needs proven criteria.** `evidence` is ready only when every success criterion of the spec
  has a `verify:` command that passed on HEAD's content: run `node $K criteria --run` (phase 6) after the
  last commit, from the worktree. At `exploration` and `routine` the criteria are reported, a failure is
  visible in `criteria`, but `ready` does not depend on them.

`exploration` lets the push gate through unreviewed under a larger ceiling, but `evidence.ready` still
needs the review: a factory never opens an unreviewed PR, whatever the tier.

## The orchestrator does not go around the generator

- **It never pushes** the generator's branch: the review gate only sees pushes made in Claude Code. A
  push by the orchestrator is a push nobody checked.
- **It never writes or fixes code** itself, nor edits `SPEC.md`, `tasks/` or the tests between phases: what
  it changes is not reviewed, not gated, and not charged to the work item.
- **It refuses a PR whose evidence is not ready.** `node $K evidence --json` exits 0 only when a review is
  recorded, covers HEAD exactly, can be read and leaves no Critical nor Required finding open (and, at
  `critical`, every success criterion passed its `verify:` command). Exit 3: run a fix and review phase again
  (`missing` says what is missing), never a push by hand. A factory that accepts a Required finding does it
  by its own rule on `missing`, and says so in the PR: Kaizen has no command for it, since the generator could
  run it too.

## What the factory tells the next cycle

The factory knows what failed on the preview; the generator must not learn **how** it was tested. Report
the symptom, not the scenario: one Markdown file per defect in the inbox, the folder
`node $K status --json` names in `state.inbox` (shared state: it survives the worktree, and with
`KAIZEN_STATE_DIR` the fresh clone):

```bash
INBOX=$(node "$K" status --json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).state.inbox))')
mkdir -p "$INBOX"
cat >"$INBOX/$(date +%s)-refund-stock.md" <<EOF
---
title: Refunding an order leaves the stock unchanged
branch: $BRANCH
files: [src/refunds/**]
---
After refunding order 1042, the product page still shows 0 in stock. Expected 1.
EOF
```

The orchestrator writes it, from outside the session — Claude writing the inbox is refused. A report that
reads like a scenario (`Scenario:`, `Given` / `When` / `Then`) is skipped by `learn suggest`, which says so:
restate it as what a user saw. The harvest phase (8) reads the inbox with the gates' friction; remove a
report once its candidate is decided ([format](../concepts/learnings.md#the-inbox-what-a-factory-saw)).

## The evidence

`node $K evidence --json` prints `kaizen.evidence/1`
([every field](../reference/cli.md#evidence---json---base-ref)): the review (does it cover HEAD, which
model ran it, its Critical/Required findings), the quality gate's last result, weakening findings,
friction and cost of the branch, the learnings cited and the learning candidates left, the risk tier and each success criterion with its last result (`pass`, `fail`,
`not_run`, `no_verify` — `evidence` reads what `criteria --run` recorded, it never runs a command), and
`ready` with the `missing` reasons. Attach it to the PR body: the evaluator and the
human read the same facts. To make the forge require it, post it as a commit status with the factory's
own token ([the forge guide](forge.md#the-evidence-in-ci)) — a hosted CI clone has no recorded review and
cannot compute it itself.

## Cost

Every turn is charged to the branch's work item (its Jira key, else `branch:<name>`) by the Stop hook, in
the shared state: removing the worktree keeps it. Read it from the main clone with
`node $K cost <branch or key> --json`, or in `evidence`'s `cost` (list prices in $, an estimate). The
`total_cost_usd` that `claude -p --output-format json` prints per call is the other side of the same
spend; the ledger adds the attribution to a feature or a fix.

## A minimal orchestrator

```bash
#!/usr/bin/env bash
# factory-run.sh <repo> <branch> <request file> — one change, from the request to a PR, unattended.
# Needs: git, gh, node, claude; Kaizen enabled by the repository's .claude/settings.json.
set -euo pipefail
REPO=$(cd "$1" && pwd); BRANCH=$2; REQUEST=$(cat "$3"); TITLE=$(head -n 1 "$3")
K=${KAIZEN_CLI:?set KAIZEN_CLI to the path of Kaizen scripts/kaizen.mjs}
GATES='The spec and plan gates are approved in advance: do not ask questions; decide, and write each decision with its trade-off in the spec'"'"'s "Decisions" section.'
JOB=$(mktemp -d); WT=$JOB/wt   # the job's files (evidence, PR body) beside the worktree, never in it; kept as its record
LOG="${TMPDIR:-/tmp}/factory-$(printf %s "$BRANCH" | tr '/' '-').log"

git -C "$REPO" fetch -q origin
git -C "$REPO" worktree add -q -b "$BRANCH" "$WT" origin/main
# The state survives the removal; a worktree left dirty is kept, to look at what the job did not commit.
trap 'git -C "$REPO" worktree remove "$WT" 2>/dev/null || echo "worktree kept: $WT" >&2' EXIT
cd "$WT"
node "$K" doctor --strict >/dev/null || { node "$K" doctor; exit 1; }

phase() { claude -p "$1" --permission-mode bypassPermissions --output-format json >>"$LOG"; }

node "$K" contract open
phase "/kaizen:spec $REQUEST. $GATES"
node "$K" contract close
phase "/kaizen:plan. $GATES"
phase "/kaizen:build auto. $GATES"
phase "/kaizen:review"
phase "Push the branch: git push -u origin $BRANCH. Do not open the pull request."
# risk critical: the push above is refused in bypass mode — a person pushes the reviewed branch.

# The success criteria's verify: commands, run on HEAD and recorded for the evidence (exit 1: one failed).
node "$K" criteria --run >>"$LOG" || true
# The factory refuses a PR without a ready evidence: exit 3 = not ready, the reasons in .missing.
if ! node "$K" evidence --json >"$JOB/evidence.json"; then
  echo "not ready:"; node -e 'for (const m of require(process.argv[1]).missing) console.log(" - " + m)' "$JOB/evidence.json"
  exit 3
fi
{ echo "Built unattended by Claude Code with Kaizen."; echo; echo '```json'; cat "$JOB/evidence.json"; echo '```'; } >"$JOB/body.md"
gh pr create --base main --head "$BRANCH" --title "$TITLE" --body-file "$JOB/body.md"
phase "/kaizen:watch"
node "$K" cost "$BRANCH"
```

It stops at the PR. What decides the merge — hidden scenarios played on a preview by an evaluator that
never reads the code, a rule you can check — is the factory's
([Kaizen inside a software factory](../concepts/factory.md#the-loop)).

## Limits

- **The gates stop forgetfulness, not cheating.** A generator set on going around a hook can; the
  factory's separation (scenarios out of reach, an evaluator without the code) and the forge's rules
  ([forge guide](forge.md)) are what hold.
- **`evidence` reports Kaizen's records**, not the product's quality: green checks the generator wrote and
  a review by the same model family are evidence of method, not of correctness.
- **Concurrency.** Parallel jobs on different branches never share a state file but the append-only logs;
  two jobs on the same branch at once are not supported (git refuses the second worktree anyway).
