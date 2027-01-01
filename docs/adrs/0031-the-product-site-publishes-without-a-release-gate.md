---
number: "0031"
title: The product site publishes without a release gate
status: Accepted
approval_date: 2026-12-27
---

# The product site publishes without a release gate

## Context

### Problem

The product site in `site/` deploys from the same repo as the Workers. Every Worker deploy waits for the release gate (ADR [0003](0003-release-gated-deploys.md)). The site needs its own answer: does it wait for a release too?

### Current State

- The site is not part of the released product. Nothing in `site/` ships in a Worker or in the CLI.
- `release-please-config.json` excludes `site`, so a change there cuts no release.
- The agent runbook on the site is built from `docs/setup.md` (ADR [0030](0030-the-agent-runbook-is-built-from-the-setup-guide.md)). It puts a fork on the latest release (ADR [0029](0029-forks-run-release-tags-only.md)).
- The site must not go live before issues #10, #11 and #12 are closed.

### Goals

1. A merged change to the site goes live without waiting for a product release.
1. The site can merge and be tested before it is published, and a fork never publishes it.

### Constraints & Considerations

- Security: only the job that deploys can write to GitHub Pages.
- Operational: the page shows the version from the root `package.json`, so a release must redeploy the site.

### Options Considered

**Option 1: publish from `main` on merge, behind a switch (chosen).**

- Summary: `site-pages.yml` publishes on every push to `main` that touches a file the site is built from, while the variable `CI_SITE_DEPLOY_ENABLED` is `true`.
- Pros: a merged change is live at once, and a pending release never holds it.
- Cons: the live site can describe a change that is not released yet.

**Option 2: gate the site like the Workers.**

- Summary: `site-pages.yml` runs the release gate first.
- Pros: the live guide never gets ahead of a pending release; one rule for every deploy.
- Cons: while a version bump is pending, a change to the site's text waits for a release of a product it is not part of.

**Option 3: publish only on a release.**

- Summary: the release is the only trigger.
- Pros: the site always matches a release.
- Cons: a change to the site alone cuts no release, so it waits until something else does.

## Decision

| Item | Description |
| --- | --- |
| Chosen Solution | Option 1, an exception to ADR [0003](0003-release-gated-deploys.md) |
| Rationale | The site is not part of the released product, so a product release has no reason to hold it |
| Rejected Alternatives | Option 2: while a version bump is pending, a change to the site waits for a release that it is not part of. Option 3: it always waits for one |
| Key Assumptions | Release PRs are merged promptly, as ADR [0003](0003-release-gated-deploys.md) also assumes |
| Implementation Outline | `.github/workflows/site-pages.yml`, `CI_SITE_DEPLOY_ENABLED` in `.github/settings-names.json`, `scripts/site-workflows.test.mts` |
| Approval | 2026-12-27 |

The rules:

- **No gate.** `site-pages.yml` does not run `check-pending-release`. The Worker deploys keep the gate.
- **The switch.** Every job in `site-pages.yml` and the scan workflows (`site-scan-*.yml` since 2027-01-01, `site-agent-checks.yml` before) runs only while `CI_SITE_DEPLOY_ENABLED` is `true`. It is a switch and not a gate: it turns publishing on or off, and never asks whether a release is pending.
- **Tests before the deploy.** `site-pages.yml` type-checks and tests the site before it publishes. `test-site.yml` is path-filtered, so it cannot be a required check (ADR [0006](0006-tests-gate-prs-not-deploys.md)).

## Consequences

Positive Impacts:

- A correction to the site or the setup guide is live as soon as it merges.
- The site merges and is tested with publishing off, and a fork does not inherit the variable.

Trade-Offs:

- The live guide and runbook can briefly be ahead of the release that forks run.
- The repo has two deploy rules: the Workers wait for a release, and the site does not.

Risks & Mitigations:

- A guide change describes something that the latest release does not have → merge the release PR promptly, or hold the guide change until the release ([`docs/site.md`](../site.md#the-runbook)).
- The switch is taken for a gate and turned on too early → [`docs/site.md`](../site.md#publishing-switch) starts its steps with what must be done first.
- Turning the switch off does not take down a published page → `docs/site.md` says to unpublish it in the Pages settings.

Follow-Up Actions:

- Turn the switch on at launch, after issues #10, #11 and #12 are closed and the trial of the runbook has passed.

## References

- Issue: [#38](https://github.com/andrewconnell/slingshot/issues/38)
- PR: [#51](https://github.com/andrewconnell/slingshot/pull/51)
- Design: [`docs/superpowers/specs/issue-038-20261226-product-site-design.md`](../superpowers/specs/issue-038-20261226-product-site-design.md)
- Docs: [`docs/site.md`](../site.md#publishing-switch), [`docs/build-code-release.md`](../build-code-release.md)
- Related ADRs: [0003](0003-release-gated-deploys.md), [0006](0006-tests-gate-prs-not-deploys.md), [0029](0029-forks-run-release-tags-only.md), [0030](0030-the-agent-runbook-is-built-from-the-setup-guide.md)
