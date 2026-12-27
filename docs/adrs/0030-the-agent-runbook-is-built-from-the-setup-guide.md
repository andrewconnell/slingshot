---
number: "0030"
title: The agent runbook is built from the setup guide
status: Accepted
approval_date: 2026-12-27
---

# The agent runbook is built from the setup guide

## Context

### Problem

Slingshot has two setup documents: a guide for a person, `docs/setup.md`, and a runbook for an agent, `/llms.txt` on the product site. Both give the same commands, settings and permissions. If they disagree, an agent can stall or leave a broken instance.

### Current State

- `docs/setup.md` is the step-by-step guide, written for a person.
- `site/content/llms.txt` is the runbook's source. The build of the product site writes the served `/llms.txt` from it.
- The two need different prose. The runbook adds scope, secret handling, a check for each step, and the points where the agent stops for a person.

### Goals

1. One source for the setup steps, so the guide and the runbook cannot disagree.
1. A mistake in the link between them fails the build.

### Constraints & Considerations

- Security: the runbook says what an agent must never do with a token or a secret, which the guide does not need to say to a person.
- Technology: `llms.txt` is read away from the repository, so a relative link in it does not resolve.

### Options Considered

**Option 1: copy marked blocks of the guide at build time (chosen).**

- Summary: `docs/setup.md` marks its command blocks and tables with names, and the runbook names each block where it belongs.
- Pros: one source for the commands and the tables; the prose around them can differ.
- Cons: a guide edit can fail the site build; a block's text must read correctly for both a person and an agent; the parser is one more tool to keep.

**Option 2: two hand-written documents.**

- Summary: the guide and the runbook each hold their own commands.
- Pros: no parser; each text has one reader.
- Cons: every change is made twice, and nothing stops the two from disagreeing.

**Option 3: serve the guide itself as the runbook.**

- Summary: `/llms.txt` is `docs/setup.md`, or points to it.
- Pros: one document, and no parser.
- Cons: the guide has no place for the runbook's scope, secret handling, checks and stop points, which are for an agent.

## Decision

| Item | Description |
| --- | --- |
| Chosen Solution | Option 1 |
| Rationale | The commands and tables have one source, and the prose can still differ for each reader |
| Rejected Alternatives | Option 2: the two can disagree; Option 3: an agent needs rules and stop points that the guide does not have |
| Key Assumptions | The setup steps are the same for a person and an agent; only the prose around them differs |
| Implementation Outline | The markers in `docs/setup.md`, `scripts/doc-includes.mts`, `includesFrom` in `site/content/site.yml`, `site/content/llms.txt`, `scripts/setup-doc.test.mts`, `site/test/runbook.test.ts` |
| Approval | 2026-12-27 |

The rules:

- **Source.** Commands that change GitHub or Cloudflare, and tables of settings or permissions, come from a block of `docs/setup.md`. The runbook's own text may add read-only checks and sign-in commands, which refines the design's "every command block".
- **Both ways.** The build fails when the runbook names a block that does not exist, and when it leaves out a block that does.
- **Links.** A link inside a block starts with `https://`, or the build fails.

## Consequences

Positive Impacts:

- A changed command reaches the guide and the runbook in one edit.
- A renamed, removed or forgotten block fails the build instead of leaving a gap in the runbook.

Trade-Offs:

- An edit to `docs/setup.md` can fail the site build, so `test-site.yml` also runs when the guide changes.
- Text inside a block must read correctly for both a person and an agent.
- `scripts/doc-includes.mts` and its tests are one more tool to keep.

Risks & Mitigations:

- A block speaks to the person as "you", which an agent can take for itself → the runbook's opening says who is who, and that the runbook wins when the two seem to differ.
- A guide edit is correct for a person but breaks a rule of the runbook → `site/test/runbook.test.ts` checks the filled-in runbook.

Follow-Up Actions:

- Try the runbook once on a fresh fork, with an agent that does not know this repo, before the site is published.

## References

- Issue: [#38](https://github.com/andrewconnell/slingshot/issues/38)
- PR: [#51](https://github.com/andrewconnell/slingshot/pull/51)
- Design: [`docs/superpowers/specs/issue-038-20261226-product-site-design.md`](../superpowers/specs/issue-038-20261226-product-site-design.md)
- Docs: [`docs/site.md`](../site.md#the-runbook), [`docs/setup.md`](../setup.md)
- Related ADRs: [0029](0029-forks-run-release-tags-only.md), [0031](0031-the-product-site-publishes-without-a-release-gate.md)
