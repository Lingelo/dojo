# The stops at the forge

Kaizen's hooks run inside Claude's session: they keep the agent on the method by habit, early and for
free. They read commands, not intentions — a script, an alias or a tool calling `git` gets past them
([known limits](../concepts/gates.md#known-limits)), and the command reader is
[frozen](../concepts/gates.md#freeze-policy) rather than chased. What holds whatever the agent does lives
on the forge, outside its reach. This guide sets it up, on GitHub and on GitLab.

```
  Claude's session                 the forge                          the factory (if any)
  ----------------                 ---------                          --------------------
  hooks: early, by habit   push    branch protection: no direct       hidden acceptance scenarios
  quality, contract,      ------>  push, no force push                kaizen evidence -> a status
  review, weakening,               required checks: weakening scan,   on the commit, with its own
  secrets                          secrets scan (, evidence)          token
                                   required review, code owners
                                          |
                                          v
                                   merge: a person, or the factory's policy — never Kaizen
```

| Setting | Stops | Section |
|---|---|---|
| Branch protection | a push to the default branch by any means | [Protect the default branch](#protect-the-default-branch) |
| Required checks | a weakened test or a secret, however it was committed | [The checks in CI](#the-checks-in-ci) |
| The evidence as a check | a branch whose review does not cover its HEAD, or leaves a Critical or Required finding open | [The evidence in CI](#the-evidence-in-ci) |
| Code owners | `critical` work merged without the people it needs | [Critical work needs people](#critical-work-needs-people) |

## Protect the default branch

**GitHub** — *Settings → Rules → Rulesets → New branch ruleset* (or *Settings → Branches → Add branch
protection rule*), target the default branch:

- *Require a pull request before merging*, with *Required approvals: 1* and *Dismiss stale pull request
  approvals when new commits are pushed*;
- *Require status checks to pass*, adding the jobs below once they have run once;
- *Block force pushes* and *Restrict deletions*;
- no bypass list (or only people): an agent's token must not be on it.

**GitLab** — *Settings → Repository → Protected branches*, the default branch: *Allowed to merge*:
Maintainers (or Developers + Maintainers), *Allowed to push and merge*: **No one**, *Allowed to force
push*: off. *Settings → Merge requests*: *Pipelines must succeed*. Approval rules and *Code owner approval*
need GitLab Premium.

The account Claude's session uses — a developer's, or the factory's bot — must not be able to bypass these
rules: Kaizen's `review-gate.mjs` asks before a push, the forge refuses it.

## The checks in CI

`kaizen weakening scan --base <base>` runs the analysis of the commit gate on the whole branch — tests
deleted or disabled, assertions removed, coverage thresholds lowered, CI made non-blocking, `|| true`,
a spec's tier lowered — whatever wrote the commits. `kaizen secrets scan --base <base>` does the same for
secrets. Both exit 1 on a finding, need Node 18 or later and **the full history** (a shallow clone has no
merge base). Kaizen has no npm package: the job fetches the dojo repository **at a commit you choose** —
pin it, and move the pin after reading the [changelog](../../CHANGELOG.md), as you would for any code that
runs in your CI.

**The configuration comes from the base branch.** The scans read `.kaizen/config.json` and
`config.local.json` (`weakening.ignore`, `weakening.tests`, `secrets.ignore`…), and `weakening scan` does
not analyse `.kaizen/` itself. Read from the pull request's checkout, a PR that deletes a test and adds its
path to `weakening.ignore` would pass its own check. The jobs below put the base branch's configuration in
place first; a change to `.kaizen/` is then a change for its code owners
([below](#critical-work-needs-people)) — Kaizen's in-session gate stops Claude loosening it, nothing in CI
does.

### GitHub Actions

`.github/workflows/kaizen-forge.yml`:

```yaml
name: kaizen-forge
on:
  pull_request:
permissions:
  contents: read
jobs:
  weakening-and-secrets:
    runs-on: ubuntu-latest
    env:
      KAIZEN_SHA: 0000000000000000000000000000000000000000  # a commit of Lingelo/dojo: pin it
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0            # the merge base must be there
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - name: Kaizen at a pinned commit
        run: |
          git clone --quiet --filter=blob:none https://github.com/Lingelo/dojo "$RUNNER_TEMP/dojo"
          git -C "$RUNNER_TEMP/dojo" checkout --quiet --detach "$KAIZEN_SHA"
      - name: The base branch's Kaizen configuration (a PR cannot whitelist its own change)
        run: |
          rm -rf .kaizen
          if git cat-file -e "origin/$GITHUB_BASE_REF:.kaizen/config.json" 2>/dev/null; then
            git checkout "origin/$GITHUB_BASE_REF" -- .kaizen/config.json
          fi
      - name: No weakened verification
        run: node "$RUNNER_TEMP/dojo/plugins/kaizen/scripts/kaizen.mjs" weakening scan --base "origin/$GITHUB_BASE_REF"
      - name: No secret
        run: node "$RUNNER_TEMP/dojo/plugins/kaizen/scripts/kaizen.mjs" secrets scan --base "origin/$GITHUB_BASE_REF"
```

Then make `weakening-and-secrets` a required status check. For a supply chain as strict as the rest, pin
the two actions to a commit SHA too.

### GitLab CI

In `.gitlab-ci.yml`:

```yaml
kaizen-forge:
  stage: test
  image: node:22
  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"
  variables:
    GIT_DEPTH: "0"                  # the merge base must be there
    KAIZEN_SHA: 0000000000000000000000000000000000000000  # a commit of Lingelo/dojo: pin it
  script:
    - T="$CI_MERGE_REQUEST_TARGET_BRANCH_NAME"
    - git fetch --quiet origin "+refs/heads/$T:refs/remotes/origin/$T"
    - git clone --quiet --filter=blob:none https://github.com/Lingelo/dojo /tmp/dojo
    - git -C /tmp/dojo checkout --quiet --detach "$KAIZEN_SHA"
    # The base branch's Kaizen configuration: a merge request cannot whitelist its own change.
    - rm -rf .kaizen
    - if git cat-file -e "origin/$T:.kaizen/config.json" 2>/dev/null; then git checkout "origin/$T" -- .kaizen/config.json; fi
    - node /tmp/dojo/plugins/kaizen/scripts/kaizen.mjs weakening scan --base "origin/$T"
    - node /tmp/dojo/plugins/kaizen/scripts/kaizen.mjs secrets scan --base "origin/$T"
```

With *Pipelines must succeed*, a merge request whose job fails cannot be merged.

**When the scan is wrong.** A feature removed with its tests is a true finding with a good reason: the
job fails, a person reads it and decides — merge anyway (an administrator, or a re-run after
`weakening.ignore` for a path the analysis misreads). Do not make the job non-blocking: Kaizen's own commit
gate would flag that change as a weakening, and rightly.

## The evidence in CI

`kaizen evidence` says whether a review is recorded for the branch's HEAD (and, at `critical`, whether
every success criterion's `verify` passed) — exit 0 ready, 3 not. Where it works must be said plainly:
**the recorded review lives in the state of the machine that ran Claude's session**
([where the state lives](../reference/state-and-files.md#where-the-state-lives)). A hosted CI runner
clones the repository fresh: it has no review recorded, and `evidence` there always says *not ready*. Two
setups work:

**1. The factory posts the evidence as a commit status** (any runner, any CI). After Claude has pushed,
the factory — not the session — runs `evidence` in the job's checkout and sets a status on the pushed
commit, with a token the session never sees:

```bash
SHA=$(git rev-parse HEAD)
# The branch's own configuration decides where evidence reads the review (state.dir wins over
# KAIZEN_STATE_DIR): a branch that changes it gets no automatic status — a person reads it.
if ! git diff --quiet origin/main...HEAD -- .kaizen/config.json .kaizen/config.local.json; then STATE=failure
elif node "$K" evidence --json --base origin/main >"$JOB/evidence.json"; then STATE=success; else STATE=failure; fi
gh api "repos/$OWNER/$REPO/statuses/$SHA" -f state="$STATE" -f context=kaizen/evidence \
  -f description="kaizen evidence (exit 0 = ready)"
```

Then require `kaizen/evidence` in the branch protection. The status is bound to the commit: a new push
has none until the factory runs `evidence` again. On GitLab, the factory can do the same with the commit
status API (`POST /projects/:id/statuses/:sha`), or simply refuse to open the merge request — as the
[headless guide](headless.md) does.

**2. A runner that shares the factory's state.** A self-hosted runner on the factory's machine, with the
same `KAIZEN_STATE_DIR` (one sub-folder per repository, named from its origin URL without the scheme,
the user and `.git`: `git@github.com:o/r.git` and `https://github.com/o/r` share it, a different host
name or letter case does not). It must check out the **PR's head** on a branch of the **same name** — a pull request's merge
commit is another HEAD, and a detached HEAD has no branch state:

```yaml
  evidence:
    runs-on: [self-hosted, kaizen-factory]
    env:
      KAIZEN_STATE_DIR: /srv/kaizen-state          # the factory's
      KAIZEN: /srv/dojo                            # the factory's Kaizen, at its pinned commit
    steps:
      - uses: actions/checkout@v4
        with:
          ref: ${{ github.event.pull_request.head.sha }}
          fetch-depth: 0
      - run: git switch --quiet -C "$GITHUB_HEAD_REF"
      - name: The PR does not move Kaizen's state or configuration
        run: |
          if ! git diff --quiet "origin/$GITHUB_BASE_REF"...HEAD -- .kaizen/config.json .kaizen/config.local.json; then
            echo "this PR changes Kaizen's configuration, a person reviews it"
            exit 1
          fi
      - run: node "$KAIZEN/plugins/kaizen/scripts/kaizen.mjs" evidence --base "origin/$GITHUB_BASE_REF"
```

The `.kaizen/` check matters: `state.dir` in the branch's configuration wins over `KAIZEN_STATE_DIR`, so a
branch that changed it would choose the folder `evidence` reads the review from.

Both are **optional**: a team whose people review every PR on the forge has its stop already — the
required review. The evidence check is for a factory that wants Kaizen's records to gate the merge too.
Either way it proves method, not correctness: a review by the same model family that wrote the code is
evidence the review happened, not that the code is right.

## Critical work needs people

A spec's `Risk: critical` makes Kaizen stricter — the review must cover HEAD exactly, every push is put
to a person, `evidence` needs every criterion proven ([risk tiers](../concepts/gates.md#risk-tiers)). The
forge cannot read that line. What it can do is require the right people on the right paths: a
`CODEOWNERS` file (GitHub: `.github/CODEOWNERS`; GitLab: `CODEOWNERS` at the root, in `.gitlab/` or
`docs/`) naming owners for the paths your `risk.hints` point at, and for what keeps the gates themselves:

```
# What critical work touches: a person who knows it reviews it
/src/auth/                 @your-org/security
/src/payments/             @your-org/payments
# What keeps the gates: nobody loosens them alone
/.kaizen/                  @your-org/tech-leads
/.github/workflows/        @your-org/tech-leads
/SPEC*.md                  @your-org/tech-leads
```

Then *Require review from Code Owners* (GitHub ruleset or branch protection) or *Code owner approval* on
the protected branch (GitLab Premium). An agent's approval never counts: the bot account that runs Claude
must not be a code owner.

## Checklist

- [ ] The default branch refuses direct and force pushes, for every account an agent uses
- [ ] A review is required before a merge, stale approvals dismissed
- [ ] `weakening scan` and `secrets scan` run on every PR, with the full history, Kaizen pinned to a
      commit, with the base branch's `.kaizen/` configuration — and are required checks
- [ ] (factory) `kaizen/evidence` posted by the factory with its own token, and required
- [ ] `CODEOWNERS` covers the hinted paths, `.kaizen/`, the CI and the specs; code owner review required
