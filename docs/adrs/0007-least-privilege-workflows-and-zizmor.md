---
number: "0007"
title: Workflows get least privilege per job, and zizmor gates every change
status: Accepted
approval_date: 2026-12-12
---

# Workflows get least privilege per job, and zizmor gates every change

## Context

### Problem

actionlint checks workflow syntax and types only. Nothing else audits GitHub Actions workflows for security: a job holding permissions or credentials it does not use, an expression that injects an event value into a shell, a token left on disk for later steps. This repo is public and runs third-party actions and npm packages in CI, so a compromised dependency in a test job must not be able to reach anything valuable.

### Current State

- Third-party actions are pinned to full commit SHAs (`scripts/actions-pinned.test.mts`).
- No workflow uses `pull_request_target` or `workflow_run`.
- The repo is public, so Code Scanning is free. The `zizmor` job runs the action twice: an informational SARIF upload to Code Scanning, then the gate. The gate does not depend on the upload.

### Goals

1. A job holds only the permissions and credentials it uses.
1. A new workflow or step that breaks that fails CI before merge.

### Constraints & Considerations

- The release gate (ADR [0003](0003-release-gated-deploys.md)) checks out with `filter: blob:none` and runs `git show <before>:package.json`. A partial clone fetches that blob on demand, which needs the persisted token. Without it the command fails, and the gate never recognizes a release commit.
- An App token requesting a permission the App installation lacks fails outright at token creation.

### Options Considered

**Option 1: zizmor in CI, fix every medium-or-higher finding, suppress the rest inline with reasons (chosen).**

- Pros: catches regressions on every PR; one tool covers workflows, composite actions and `dependabot.yml`; online audits flag impostor commits and known-vulnerable actions.
- Cons: another pinned tool Dependabot does not bump; suppressions to maintain.

**Option 2: fix findings once, no CI gate.**

- Pros: no new job.
- Cons: the next workflow edit can reintroduce any of them unseen.

**Option 3: code scanning with zizmor SARIF output only.**

- Pros: findings tracked in the Security tab.
- Cons: findings do not block the PR that introduces them. In SARIF mode the action never fails on findings, so it cannot be the gate.
- Outcome: rejected as the gate, adopted as a second, informational step (see Amendments).

## Decision

| Item | Description |
| --- | --- |
| Chosen Solution | Option 1 |
| Rationale | Least privilege only holds if a check enforces it, and zizmor is the purpose-built tool |
| Rejected Alternatives | Option 2 decays; Option 3 reports but does not gate, so it runs only as an informational extra |
| Key Assumptions | zizmor's medium-and-above audits have a low false-positive rate on this repo |
| Implementation Outline | `.github/zizmor.yml`, `npm run lint:workflows:security`, a `zizmor` job in `test-scripts.yml` with two zizmor-action steps (SARIF upload, then gate), `scripts/zizmor-version.test.mts` |
| Approval | 2026-12-12 |

The rules:

- **Permissions:** every workflow sets `permissions: contents: read` at the top. A job that needs more declares its own `permissions:` block. `id-token: write` is never granted at the workflow level. The repository's default workflow token is read-only.
- **Credentials:** every checkout sets `persist-credentials: false`, except a partial clone (`filter: blob:none`), which keeps the token and carries `# zizmor: ignore[artipacked]` on the `filter:` line.
- **Expressions:** values from inputs or events reach `run:` through `env:`, never inline.
- **Shell:** every workflow sets `defaults: run: shell: bash`, and every composite action `run` step sets `shell: bash`.
- **App tokens** request only the `permission-*` scopes the job uses, and never a scope the App installation lacks.
- **Dependabot** waits 7 days (`cooldown`) before proposing an action release.
- **Gate:** the `zizmor` job fails on any unsuppressed medium-or-higher finding, online audits on. The gate is the second zizmor-action step (`advanced-security: false`, `annotations: true`). The first step uploads SARIF to Code Scanning (`advanced-security: true`) with `continue-on-error: true`; it never fails on findings and is informational only. Suppressions go inline with a reason. Repo-wide settings live in `.github/zizmor.yml`; the `self-repository` audit is disabled because local actions stay `./.github/actions/<name>` (ADR [0008](0008-workflow-dependencies-are-locked-in-actions-lock.md)).
- **Version:** zizmor is pinned in `package.json` and in the `version` input of every zizmor-action step, and `scripts/zizmor-version.test.mts` requires at least two such steps and fails when any differs from `package.json`.
- **Job permissions:** the `zizmor` job holds `security-events: write` (plus `contents: read`) for the SARIF upload. No other job gets it.

## Consequences

Positive Impacts:

- A compromised npm package in a test job cannot mint a deploy credential.
- Checkout tokens no longer sit on disk for later steps or uploaded artifacts to leak.
- New workflows inherit the rules through the CI gate rather than through review.

Trade-Offs:

- Partial-clone checkouts keep the token for the whole job, including npm installs. The token is `contents: read` only.
- Two pins of zizmor to bump by hand, and the job holds a second pin per step.
- Each PR runs zizmor twice.
- The Code Scanning upload is best-effort: `continue-on-error` hides upload failures, so the Security tab can lag the gate.
- Fork PRs get a read-only token and cannot upload; the gate step still runs for them.

Risks & Mitigations:

- A zizmor upgrade can add audits that fail the gate → bump deliberately and fix or suppress in the same PR.
- The narrowed App token may miss a permission release-please needs → the first release run shows it, and adding a `permission-*` input fixes it.

Follow-Up Actions:

- None.

## Amendments

- 2026-12-12: the `zizmor` job gained a first, informational step that uploads SARIF to Code Scanning, ahead of the gate. Option 3 stays rejected as a gate but is used as an extra. Current State, Implementation Outline, the Gate and Version rules, the `security-events: write` grant and Consequences were updated in place.

## References

- zizmor: https://docs.zizmor.sh/
- Related ADRs: [0003](0003-release-gated-deploys.md) (release gate, partial clones), [0008](0008-workflow-dependencies-are-locked-in-actions-lock.md)
