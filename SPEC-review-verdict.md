# Spec Delta: Kaizen 1.7.1 — a review that asks for changes is never recorded as ready

Status: active
Risk: critical

> Written by hand: `/kaizen:spec` and `/kaizen:plan` are reserved to a person, and this run is headless. Gates
> approved in advance by Angelo ("go", 2026-12-24). The decisions below are the author's, each with its
> trade-off.

## Objective

Between 2026-12-22 and 2026-12-24, Kaizen 1.7.0 recorded `ready`, 0 findings, for reviews that asked for
changes. Three branches were shipped with their required point unfixed. The review record is what the push
gate, `kaizen evidence` and a factory trust: it must be read from the message that ends the review, in the
language it is written in, and fail closed when it cannot be read.

## Current Behavior

- `review-hooks.mjs --stop` takes the pending mark at the first Stop and reads that turn's last message. When
  the review waits for a background agent, that message is an interim one; the real review comes in the turn
  the task notification starts, and is never read.
- A `code-reviewer` persona launched in the background returns a launch notice (`status: "async_launched"`,
  no `content`): its empty text is read as `ready`.
- `verdictOf` answers `ready` for any text it does not understand, the empty one included. `verdictOf` and
  `findingsOf` know the English template only; bold numbered items and paragraphs are not findings.
- `kaizen evidence` holds on `blocked` only: a `REQUEST CHANGES` review, or Required findings, still say ready.

## What Claude Code offers (looked up on 2026-12-24, Claude Code 2.1.357)

| Fact | How it is known |
|---|---|
| Stop input has `last_assistant_message` and `background_tasks` (`id`, `type`, `status`, …; empty when nothing is in flight) | official hooks documentation; **not observed**: `claude -p` was refused in this session |
| a background launch's tool result: `status: "async_launched"`, `agentId`, no `content`; a background shell: `backgroundTaskId`; an agent resumed by SendMessage: `resumedAgentId` | real transcripts |
| the end of a task: a `<task-notification>` with `<task-id>`, `<tool-use-id>` (the launching call), `<status>` and, for an agent, its whole report in `<result>`, HTML-escaped; written as `queue-operation` `enqueue`, then delivered as a `user` entry (`origin.kind: "task-notification"`) or a `queued_command` attachment when it lands mid-turn | real transcripts |
| code is edited while a background reviewer runs | a real session |

Neither source alone is enough: the field may be missing on an older version, the transcript does not say
that a task was killed silently. Both are read.

## New Behavior

### 1. The message that ends the review

- The Stop hook reads `last_assistant_message`, else the transcript's last answer.
- **Work the review started** = the launches the transcript shows after the mark (agents, resumed agents,
  shells). A server started before the review does not count.
- **Still running** = launched, not notified, and still listed in `background_tasks` when that field is there.
  A notification queued but not delivered yet counts as running: a turn is about to start from it.
- While some is running, nothing is recorded and the mark stays. The reviewed tree is frozen at the first Stop
  held: what is edited while waiting is unreviewed.
- An agent that never returns: nothing is ever recorded (the mark expires after 6 h). Stopping it, or running
  the review again, gets out of it. A session closed in between: nothing is recorded.
- **The persona in the background**: nothing is recorded at launch; the branch, head and tree are kept. Its
  review is read from its notification at the next Stop, or at the next `git push` of the same turn.
- A review skill loaded inside a subagent leaves no mark on the main session.
- The hooks stay silent and exit 0.

### 2. Fail closed: the verdict `unread`

- `unread` = no verdict Kaizen understands, and no Critical or Required finding. Its findings are `null`.
- It replaces an older record: an older `ready` must not cover the branch after a review nobody could read.
- The mark stays after an `unread`: a later answer of the session with an explicit verdict replaces it, for
  the tree frozen at the first one.
- The push gate stops on it like on a missing review (exploration's ceiling included) and says what to do;
  `evidence` is not ready and says the same.
- `kaizen.evidence/1` keeps its keys and exit codes (0, 3, 2).

### 3. One reader, two languages

`verdictOf` and `findingsOf` (review-reader.mjs) stay the only reader, for the hooks, `evidence` and the
reviewer evaluation.

- **Verdict**: a `Verdict:` line, the line under a `Verdict` heading, a heading ending in the verdict, a
  verdict alone on its line, a ticked box. Read clause by clause on its first sentence, with negation; the
  worst one wins.
- **Without a verdict line**: Critical findings → `blocked`, Required → `concerns`, else `unread`.
- **Sections**: French headings beside the English ones, and a bold line used as a heading.
- **Findings**: list items; bold numbered items (the bullets under them are their details); deeper headings;
  else one paragraph. "Aucun point critique", "No critical finding" are not findings.

### 4. A Required finding holds the evidence

- `evidence` is not ready while the recorded review has a Required finding or asks for changes, whatever its
  verdict line. One `missing` line says how many.
- `status` proposes the fix and a new review instead of `/kaizen:ship` in that case.
- **Accepting a finding knowingly**: no existing mechanism records it in a way the agent could not use too, so
  none is built. A person accepts it at the forge, by merging. A factory may decide on exit 3 and `missing`.
  Documented as a limit.

## Success Criteria

- A review that waits for background agents is recorded from the turn that ends it, never from the interim message.
  verify: `node --test plugins/kaizen/tests/review-turns.test.mjs`
- A persona launched in the background records nothing at launch, then the review its notification carries, for the tree it was launched on.
  verify: `node --test plugins/kaizen/tests/review-turns.test.mjs`
- A text with no recognisable verdict nor section is recorded `unread`; the push gate and `evidence` say what to do.
  verify: `node --test plugins/kaizen/tests/review-turns.test.mjs plugins/kaizen/tests/evidence.test.mjs`
- The French reviews observed are read as asking for changes with their findings; approving reviews in English and French stay `ready`.
  verify: `node --test plugins/kaizen/tests/review-reader.test.mjs`
- A Required finding, or a verdict asking for changes, makes `kaizen evidence` not ready with a clear `missing` line; its keys and exit codes do not change.
  verify: `node --test plugins/kaizen/tests/evidence.test.mjs`
- The documentation, the CHANGELOG and version 1.7.1 describe the change and warn about older records.
  verify: `node --test plugins/kaizen/tests/contracts.test.mjs plugins/kaizen/tests/diagrams.test.mjs`
- The whole suite stays green.
  verify: `node --test plugins/kaizen/tests/*.test.mjs`

## Boundaries

- **Always**: test first; state paths through `lib.mjs`; one review reader; hooks silent, exit 0.
- **Never**: edit `plugins/kaizen/agent-skills/`; extend `shell.mjs`; change `kaizen.evidence/1`'s keys or exit
  codes; let Claude accept its own finding; touch the installed plugin.

## Decisions (and trade-offs)

- **A new verdict rather than `concerns` or no record.** `concerns` lets a push out; no record leaves an older
  `ready` in force. Trade-off: `status --json` can carry a fourth value.
- **Any work the review started holds it, shells included.** Trade-off: a server the review leaves running
  must be stopped before the verdict; the gate's message says so.
- **`ready` takes an approval understood as a whole** (first review). A verdict line not understood, or an
  approval beside a negation or a condition not understood, is `unread`; any sentence of the verdict that asks
  for changes wins. "APPROVE. The changes requested last time are in" still approves. Trade-off: "Approved after
  corrections", which may look back or ahead, is `unread`.
- **Empty sections are no approval** (second review): `ready` needs the verdict in words, as agent-skills' template
  has it — so have the 12 real reviews kept from this repository. Trade-off: a review that only says "Critical:
  none" has to be asked for its verdict.
- **The skill's own message is the review**, over the personas it launched; one launched before it is awaited
  apart, and the worse verdict stands on the same code.
- **A review that changes branch on the way approves neither branch**, but from the default branch it reviews the
  one it checks out. Trade-off: a review run from a feature branch on another one has to be run again there.
- **List items keep 1.7.0's strict rule** ("None — nothing blocks the merge." is a finding). A paragraph,
  which 1.7.0 ignored, is read more leniently.
- **The push gate keeps letting `concerns` out**: unchanged. The evidence is the bar for a pull request.
- **A review still under way holds the evidence**, even over a recorded `ready`: it may contradict it.
  Trade-off: a session closed mid-review holds it for 6 h, or until a new review.
- **An agent `background_tasks` lists and the transcript does not show holds the review**: the documentation
  says the transcript may be written late.

## Known Limits

- `background_tasks` was not observed live; if its ids differed from the transcript's, a review could be read
  too early — as `unread` when it has no verdict yet, never `ready` by default.
- What a review says outside its verdict line and its Critical and Required sections is not weighed against an
  approving verdict.
- One mark per checkout: a second session's review replaces the one awaited.
- A review whose last message does not repeat its verdict ("Done, see above") is `unread`.
- A persona resumed with SendMessage is not recorded: run a new review.
- Severities written only in a table are not counted; "Required changes from the first pass" counts its items.
- Without `background_tasks` (older Claude Code), a background persona lost without a word holds the evidence for 6 h.
- A later review may downgrade a finding to Optional: Kaizen reads what the reviewer wrote.
- Records written by 1.7.0 and earlier are not corrected.
