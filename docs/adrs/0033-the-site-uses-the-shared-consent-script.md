---
number: "0033"
title: The product site uses andrewconnell.com's shared consent script
status: Accepted
approval_date: 2026-12-29
---

# The product site uses andrewconnell.com's shared consent script

## Context

### Problem

A visitor's cookie choice on `www.andrewconnell.com` did not count on `slingshot.andrewconnell.com`, and the product site measured far less than the main site.

### Current State

- The site ran only analytics that store nothing on the device, so it needed no consent.
- The site is static, on GitHub Pages. It cannot tell a visitor's region or set a response header.

### Goals

1. One cookie choice for every `andrewconnell.com` site.
1. The same analytics, under the same rules, on each of them.

### Constraints & Considerations

- This repository is public and can be forked, so a copy must not report to these accounts.
- The other project sites need the same thing, and separate copies of consent code would drift.

### Options Considered

**Option 1: load one script hosted on `www.andrewconnell.com` (chosen).**

- Summary: `www` serves a script that shows the banner and runs the analytics that need consent.
- Pros: one implementation; a fix reaches every site at once; this repository holds no consent code.
- Cons: the page runs code that changes without a commit here.

**Option 2: consent code in each site's repository.**

- Summary: copy the banner and the rules into `site/`.
- Pros: every change is reviewed here.
- Cons: the copies drift, and a privacy fix needs a release per site.

**Option 3: stay with analytics that store nothing.**

- Summary: keep Ahrefs alone.
- Pros: no banner and no third-party cookies.
- Cons: no session recordings, error reports or shared reporting with the main site.

## Decision

| Item | Description |
| --- | --- |
| Chosen Solution | 1 |
| Rationale | One choice needs one implementation, and the script's host has the same owner as this site |
| Rejected Alternatives | 2: a missed copy would ignore a visitor's no. 3: does not meet the goals |
| Key Assumptions | `www.andrewconnell.com` stays under the same owner, and the script's `v1` contract stays stable |
| Implementation Outline | The Pages build writes the script tag; ids come from repository variables; the page's events go to `window.acSiteEvents` |
| Approval | 2026-12-29 |

## Consequences

Positive Impacts:

- A choice made on any `andrewconnell.com` site counts here, and the reverse.
- No analytics id is in the repository, and a fork's deploy emits no analytics.

Trade-Offs:

- The site now sets cookies, and visitors in some regions see a banner.
- Analytics are on until a visitor says no, in every region, as on `www`.
- The browser tests load the live script, so they need a network and can fail without a change here.

Risks & Mitigations:

- A bad or compromised script reaches this page, and its tag cannot carry an integrity hash because its content changes. The script comes from the owner's own host, and removing its ids from the repository variables removes the tag.
- `www` can be unreachable. The analytics it runs then stay off, and the page works.

## References

- andrewconnell/andrewconnell.com#1869
- [`docs/site.md`](../site.md#analytics)
