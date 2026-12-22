# `/kaizen:metrics` — delivery, learnings, friction and cost

```
/kaizen:metrics                 # last 90 days
/kaizen:metrics 30d             # another window (30d, 12w, 6m)
/kaizen:metrics 12w compare     # against the previous window of the same length
/kaizen:metrics cost SHOP-412   # what one feature or fix cost, end to end
```

Every number and how it is computed: [Metrics](../concepts/metrics.md).

## When

- A periodic look — monthly, at the end of a quarter — at delivery, quality and the learning loop.
- "What did this feature cost?", "Is Kaizen worth it?"
- Before and after changing a practice, to see whether it helped.

## What you get

A report of 30 lines at most: the numbers with their method, the limits of the window, 2 or 3 findings
and 1 to 3 actions, each tied to a number.

```
Delivery (90d, approximated from main + GitHub)
  7.9 changes/week · lead time 6 h (PR opened → merged) · rework 12 % · change failure 4 %
  batch size: median 180 lines, p90 900, 31 % above pr.max_lines (400)
  by risk: critical 9 changes, change failure 0 % · routine 88, 5 % · exploration 6 · unknown 0
Learnings: 24, reuse 38 % (6 read by a plan, 4 applied in commits), 9 never cited
Friction: 14 pushes stopped (12 no review), unblocked in 18 min median, 7 % pushed without a review
Cost: feature median $4.10, most expensive SHOP-412 · per merged change: median $3.20, p90 $11 (82 % matched)
Waits: PR → first review 5 h · review → merge 2 h · CI queue 1 min (GitHub)

→ p90 of 900 lines: split with /kaizen:plan into smaller tasks
→ 9 learnings never cited: /kaizen:learn prune
```

Claude never quotes a number the CLI did not produce, says when the window has fewer than 10 changes,
and changes no code.

## Cost of one item

`node $K cost <item>` — a Jira key, `branch:<name>`, `plan:<topic>`, or `current` for the work item of
this branch — gives its tokens and its cost per model family and per token type (in $ at API list prices), from the first turn on it
(spec, plan) to the last (PR follow-up). The ledger is local to your machine.

## What shipped, and where it waited

`cost_per_change` puts a price on what reached the default branch (each merged change matched to its work
item; the share it could not match is reported, never guessed), `waits` says where a change sat idle — PR
to first human review, review to merge, CI queue. Both: [Metrics](../concepts/metrics.md#cost-per-merged-change-cost_per_change).
A long *PR → first review* with a short *review → merge* points at reviewer availability, not at the code.
