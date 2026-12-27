---
number: "0029"
title: Forks run release tags only
status: Accepted
approval_date: 2026-12-26
---

# Forks run release tags only

## Context

### Problem

People run Slingshot from their own fork, and the fork deploys through this repo's workflows. Those workflows assume a repo that cuts its own releases. A fork does not: it has no release-please App and no release PR. What a fork's `main` holds therefore decides whether it can deploy at all, and whether it runs released code.

### Current State

- The release gate (ADR [0003](0003-release-gated-deploys.md)) holds a deploy while `main` has commits since the last `slingshot@x.y.z` tag that would bump the version. It fails the job when that tag is missing.
- In this repo, merging the release PR clears a hold. A fork has nothing that does.
- release-please signs in as a GitHub App that only this repo has.

### Goals

1. A fork deploys released code, through the same gate as this repo, without `force`.
1. Updating a fork is one fast-forward.

### Constraints & Considerations

- Security: `force` bypasses the gate, so it must not be part of a normal setup or update.
- Technology: the gate reads git history and tags, so a fork needs the tags as well as the commits.
- Operational: a fork must not fail a workflow on every push because it lacks this repo's App.

### Options Considered

**Option 1: forks run release tags only (chosen).**

- Summary: a fork's `main` points at a published release tag, and only fast-forwards to newer ones.
- Pros: the fork runs a released version; the gate passes on its own rules; an update is a fast-forward.
- Cons: a fix on upstream `main` reaches a fork only with the next release; tags must be pushed with every update.

**Option 2: forks track upstream `main`.**

- Summary: a fork syncs with upstream `main` whenever its operator chooses.
- Pros: no tag to look up; GitHub's own fork sync works.
- Cons: unreleased version-bumping commits make the gate hold the fork's deploys, and only the next upstream release clears that; what does deploy is unreleased work.

## Decision

| Item | Description |
| --- | --- |
| Chosen Solution | Option 1 |
| Rationale | A fork passes the unchanged gate and runs what was released |
| Rejected Alternatives | Option 2: the gate holds its deploys while a bump is pending, and it runs unreleased work |
| Key Assumptions | Upstream publishes a GitHub release for every `slingshot@x.y.z` tag, and never moves a tag |
| Implementation Outline | `docs/setup.md` (`start-at-release` and `update`), `scripts/setup-doc.test.mts`, the job condition in `.github/workflows/release-please.yml`, `scripts/release-please-fork-guard.test.mts` |
| Approval | 2026-12-26 |

The rules:

- **`main`.** A fork's `main` points at a published `slingshot@x.y.z` tag. It only fast-forwards, to a newer release.
- **Tags.** The release tags are pushed to the fork with it, before `main` on an update. The gate then passes on its own rules, without `force`.
- **release-please.** Its job runs only where the variable `CI_RELEASE_PLEASE_APP_CLIENT_ID` is set, so it skips on forks.

## Consequences

Positive Impacts:

- A fork runs a version that this repo released.
- Forks and this repo share the same workflows and gate.

Trade-Offs:

- An operator who commits to the fork's `main` leaves this path, and merges each release by hand.
- A commit of their own that would bump the version holds the fork's later deploys, except a push that changes the version, because no release PR clears it.

Risks & Mitigations:

- A fork without the release tag cannot deploy: the job fails on purpose (ADR [0003](0003-release-gated-deploys.md)) → the setup guide pushes the tags at the start and on every update, and a test checks both commands.
- Deleting `CI_RELEASE_PLEASE_APP_CLIENT_ID` on this repo turns releases off without an error → [`docs/build-code-release.md`](../build-code-release.md) says so where it describes the variable.
- Starting at a release resets the fork's `main`, which could drop the operator's commits → the guide resets only when upstream `main` contains the fork's `main`.

Follow-Up Actions:

- Deploy a fork once with the setup guide. No fork has been deployed this way yet.

## References

- Issue: [#38](https://github.com/andrewconnell/slingshot/issues/38)
- Docs: [`docs/setup.md`](../setup.md), [`docs/build-code-release.md`](../build-code-release.md)
- Related ADRs: [0003](0003-release-gated-deploys.md)
