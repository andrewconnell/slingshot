---
number: "0034"
title: The product site's response headers come from a shared Worker
status: Accepted
approval_date: 2026-12-31
---

# The product site's response headers come from a shared Worker

## Context

### Problem

- The product site is on GitHub Pages, which sends fixed response headers and ignores `Accept`.
- So the site had no security headers and no `Link` headers, and answered a request for markdown with HTML.
- The other `andrewconnell.com` project sites are on GitHub Pages too, and have the same gap.

### Goals

1. Send the missing headers, and markdown to a client that asks for it.
1. Leave the build and the deploy of each site as they are.
1. Fix it once for all the project sites.

### Options Considered

| Option | Why or why not |
| --- | --- |
| One Worker in front of all the project sites, which stay on GitHub Pages | Chosen |
| A Worker for each site, kept in its own repo | Each repo would need a Cloudflare token, and the copies would drift |
| Move the site to a host that can set headers | It replaces a deploy that works, in every repo |
| Leave it as it is | Browsers and agents keep getting less than the page could give them, for a gap with a shared fix |

## Decision

| Item | Description |
| --- | --- |
| Chosen Solution | The site's DNS record goes through Cloudflare, where one Worker adds the headers and picks the markdown |
| Rationale | One change covers every site, and this repo needs no Cloudflare token |
| Key Assumptions | The site keeps its custom domain in GitHub Pages, and publishes an `index.md` beside each page |
| Approval | 2026-12-31 |

- The Worker is kept outside this repo. This repo describes only what it does.
- All the sites share one content policy. It starts as report-only, and is enforced once its reports are clean.

## Consequences

Positive Impacts:

- The site sends the headers and the markdown, and a new page needs no change to the Worker.
- An inline script needs no hash, because each response has its own nonce.
- The daily check of the live site fails when a header or the markdown goes missing.

Trade-Offs:

- A new third-party host needs a change outside this repo.
- The site now depends on Cloudflare as well as on GitHub Pages.

Risks & Mitigations:

- A mistake in the Worker reaches every project site. If it throws before it answers, Cloudflare serves the page from GitHub Pages without the added headers.
- GitHub may not renew its own certificate while the record goes through Cloudflare. Visitors do not see that certificate, but the site can go back to GitHub Pages directly only while it is valid ([`docs/site.md`](../site.md#when-the-site-breaks)).

## References

- andrewconnell/slingshot#88, andrewconnell/andrewconnell.com#1952
- Guide: [`docs/site.md`](../site.md#how-the-site-is-served)
