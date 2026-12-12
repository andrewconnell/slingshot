---
number: "0004"
title: Superpowers plans never reach main
status: Accepted
approval_date: 2026-12-12
---

# Superpowers plans never reach main

## Context

### Problem

A superpowers workflow leaves an implementation plan in `docs/superpowers/plans/`. A plan is a step-by-step script for one PR: file paths, code snippets, commands. Once the PR lands, the code moves on and the plan drifts, but it still looks authoritative. Repo searches return stale paths and snippets from plans next to the live code, and ADRs and specs that link plans cite them as if they were current.

### Current State

- Plans and specs are committed on the PR branch so execution and review can use them.
- `/squash-merge` (in `.claude/commands/`) is how PRs merge here.

### Goals

1. Plans stop showing up in searches of `main`.
1. The what and why, the decisions, and the how each keep one durable home.
1. Nothing a reader needs is lost. A plan stays recoverable.

### Constraints & Considerations

- Squash-merge collapses the branch, but GitHub keeps the PR's commits, so a deleted file stays reachable from the PR.
- Subagent-driven execution and review read the committed plan on the branch.

### Options Considered

**Option 1: keep plans on `main`, marked historical.**

- Pros: no tooling change.
- Cons: they still pollute searches, and links keep pointing at drifted text.

**Option 2: delete the plan in the PR before merging, and link the PR (chosen).**

- Pros: plans never reach `main`; the PR becomes the reference; plans stay recoverable from the PR's commits.
- Cons: reading an old plan takes a trip to the PR; a PR merged outside `/squash-merge` can still land its plan.

**Option 3: never commit plans.**

- Pros: nothing to clean up.
- Cons: the plan is lost with the worktree, and execution and reviewers cannot see it on the PR.

## Decision

| Item | Description |
| --- | --- |
| Chosen Solution | Option 2 |
| Rationale | The spec holds the what and why, ADRs hold the decisions, the PR holds the how. Once the PR lands, the plan duplicates the PR with drift. |
| Rejected Alternatives | Archive on `main` (still in searches); never commit (loses the plan and breaks execution and review) |
| Key Assumptions | `/squash-merge` is how PRs merge; GitHub keeps a PR's commits after a squash |
| Implementation Outline | `/squash-merge` removes the PR's plan files from the branch as its last step before merging; `.claude/rules/SUPERPOWERS.md` section 4 |
| Approval | 2026-12-12 |

The rules:

- **Plans are working files.** They are committed on the PR branch, and `/squash-merge` removes them before merging. If the removal fails, the command stops instead of merging.
- **Specs stay on `main`.** Only `docs/superpowers/plans/` is purged.
- **Link the PR, not the plan:** `- PR: [#NNN](https://github.com/andrewconnell/slingshot/pull/NNN)`. When the work landed without a PR, link the issue instead.

## Consequences

Positive Impacts:

- Searches of `main` return live code and current docs only.
- ADR and spec references point at what was actually merged and reviewed.

Trade-Offs:

- Reading an old plan means opening the PR and browsing a commit before the removal.
- `/squash-merge` pushes one more commit to the PR branch before every merge that carries a plan.

Risks & Mitigations:

- A PR merged outside `/squash-merge` keeps its plan → delete it in a follow-up commit; `grep -r superpowers/plans/` on `main` finds it.
- A new ADR or spec links a plan path out of habit → the rule file states it, and the link breaks as soon as the PR merges.

Follow-Up Actions:

- None.

## References

- Rule: `.claude/rules/SUPERPOWERS.md` section 4
- Command: `.claude/commands/squash-merge.md`
