---
number: "0015"
title: Outbound OpenGraph fetching policy
status: Proposed
approval_date:
---

# Outbound OpenGraph fetching policy

## Context

### Problem

When a link is created, or its destination changes, the admin Worker fetches the destination page and stores its OpenGraph title, description, image and site name. The destination is a URL any signed-in caller chooses, and a redirect chain can lead anywhere. Without limits, the fetch is a server-side request forgery (SSRF) vector into private networks, and a slow or huge page can hold the request open.

### Current State

- The admin Worker sets the `global_fetch_strictly_public` compatibility flag (issue [#3](https://github.com/andrewconnell/slingshot/issues/3)), so its `fetch` reaches only the public internet. Same-zone requests go through Cloudflare's front door, never straight to an origin.
- Workers cannot fetch an IP address directly (Cloudflare known issues).
- A Worker cannot resolve DNS before `fetch`, except through a DNS-over-HTTPS lookup.
- The fetch runs inline, before the D1 write, so its time adds to the API response.

### Goals

1. Never request a private or special-use host, also not through a redirect.
1. Bound the time and bytes one fetch can take.
1. Never fail a link write because the fetch failed.
1. Never log a destination or fetched content.

### Constraints & Considerations

- Security: the caller is signed in and allow-listed, but a destination can still be mistyped or point at a hostile page.
- Technology: `HTMLRewriter` parses the HTML in a stream. `fetch` with `redirect: 'manual'` exposes each hop.
- Operational: a failed fetch must leave a usable link, with empty fetched values.

### Options Considered

**Option 1: host checks on every hop on top of `global_fetch_strictly_public`, with time and size limits (chosen).**

- Summary: follow redirects by hand and refuse any hop whose URL fails a fixed set of host rules. Rely on the platform flag for DNS names that resolve to private addresses.
- Pros: catches the private and special names a URL can spell. No extra lookups. Deterministic and testable.
- Cons: a public-looking DNS name that resolves to a private address is left to the platform.

**Option 2: resolve every hostname with DNS-over-HTTPS and refuse private addresses.**

- Summary: look up A and AAAA records before each hop and check the addresses.
- Pros: catches names that resolve to private addresses.
- Cons: a rebinding attacker answers differently at check time and at fetch time, so the check does not hold. Adds a lookup per hop.

**Option 3: rely only on `global_fetch_strictly_public`.**

- Summary: no host checks in code.
- Pros: simplest.
- Cons: no defense in depth. Every special name and redirect trick depends on one platform flag.

## Decision

| Item | Description |
| --- | --- |
| Chosen Solution | Option 1 |
| Rationale | Host rules in code catch every IP-literal spelling a URL can carry and the common wildcard-DNS spellings, and the platform flag covers what a Worker cannot check before `fetch` |
| Rejected Alternatives | Option 2 (time of check differs from time of use, so DNS rebinding defeats it); Option 3 (one control, no defense in depth) |
| Key Assumptions | `global_fetch_strictly_public` keeps a Worker's `fetch` on the public internet. Workers cannot fetch IP addresses directly |
| Implementation Outline | `packages/admin/src/og/fetch.ts` (`isFetchableUrl`, `followHops`, `fetchFinal`, `fetchOpenGraph`, `fetchOgImage`); called from `packages/admin/src/links/write.ts` and, for the link editor's preview, `packages/admin/src/og/preview.ts`. Since issue [#9](https://github.com/andrewconnell/slingshot/issues/9), the link health probe (`packages/admin/src/health/probe.ts`) shares the hop loop; see Amendments |
| Approval | Pending |

The rules:

- **When it fetches.** On link create (`openGraph: 'fetch'`, the default) and on a link update when the destination changes (`openGraph: 'auto'`, the default), or always with `openGraph: 'refresh'`. `skip` never fetches.
- **Limits.** 5 s for the whole fetch, redirects included. At most 5 redirects. At most 256 KiB of body, read as a stream and then cancelled. Only `text/html` and `application/xhtml+xml`, decoded as UTF-8 and parsed with `HTMLRewriter`.
- **Manual redirects.** `fetch` runs with `redirect: 'manual'`. Each `Location` is resolved against the current URL and checked again before the next request. An unparsable `Location` is refused like a blocked URL (the link health probe records it as `bad_redirect` instead; see the 2026-12-14 amendment). The body of every redirect and error response is cancelled. A sixth redirect ends the fetch.
- **Host checks on every hop.** The hostname is checked after WHATWG URL parsing (so `0x7f000001` and `2130706433` become `127.0.0.1`) and after core's `normalizeHostname` (lowercase, one trailing dot removed, so `localhost.` and `printer.local.` cannot pass a suffix check). The fetcher refuses:
  - schemes other than `http` and `https`, credentials in the URL, and ports other than the default, 80 and 443
  - IPv4 and IPv6 literals
  - any empty label after normalization (`localhost..`, `foo..bar.com`), so extra dots cannot dodge a suffix check
  - single-label names and names whose last label is numeric
  - `localhost` and names under `.localhost`, `.local`, `.internal`, `.home.arpa`, `.invalid` and `.onion`
  - names with an embedded IPv4 address as four dot- or dash-separated octets (`127.0.0.1.nip.io`, `10-0-0-1.sslip.io`), which wildcard DNS services resolve to that address
- **Request shape.** No cookies or credentials, a fixed `User-Agent` (`SlingshotBot/1.0`).
- **Output.** At most the title (300 characters), description (1,000), image URL (an `http` or `https` `href`, at most 2048 characters) and site name (200). Precedence: `og:*`, then `twitter:*`, then `<title>` and `<meta name="description">`. Per-link overrides are stored apart and win in the KV record.
- **Failure.** The fetcher never throws. A failure returns empty values and a reason, and logs only the reason (never the URL or the error, whose message can carry the URL). The link is written anyway: a new destination stores empty values, and a failed `refresh` of an unchanged destination keeps the stored ones.
- **Preview image (issue [#7](https://github.com/andrewconnell/slingshot/issues/7)).** The link editor's preview (`GET /api/og-preview` and the app-only MCP tool `preview_open_graph`) fetches an image URL, the given one or the card's, through the same request loop (`fetchFinal`): every hop checked, manual redirects, at most 5, no cookies, the same `User-Agent`. It has its own 5 s timeout, so a preview that fetches the page and then its image takes up to 10 s. It accepts only `image/png`, `image/jpeg`, `image/gif` and `image/webp`, and only when the first bytes match that `Content-Type`, so SVG, HTML or anything with a lying header is refused (`not_image`). At most 512 KiB (`OG_IMAGE_MAX_BYTES = 524288`): a larger `Content-Length` is refused before the body is read, and the stream is cancelled once it passes the cap (`too_large`). The image is returned base64-encoded as a `data:` URL in the response and is never stored or logged; a failure logs only the reason.
- **Accepted residual (ruling F16).** Any other DNS name that resolves to a private address is left to `global_fetch_strictly_public`. That includes wildcard-DNS spellings the name checks do not decode, such as sslip.io's dash-encoded IPv6 names (`--1.sslip.io`) and hex-encoded names. The Worker does no DNS pre-resolution.

## Consequences

Positive Impacts:

- No IP literal, special-use name or dotted or dashed embedded-IPv4 name, direct or through a redirect, is fetched. Other wildcard-DNS spellings of a private host pass the name checks and rely on `global_fetch_strictly_public` (the accepted residual, ruling F16).
- One fetch costs at most 5 s and 256 KiB of body. A preview image costs at most another 5 s and 512 KiB.
- A failed fetch never blocks a link.

Trade-Offs:

- Link creates and destination changes wait for the fetch, up to 5 s.
- Pages that need cookies, JavaScript or a non-default port get no OpenGraph data.
- Legitimate names that look like an embedded IPv4 address are not fetched.

Risks & Mitigations:

- A public-looking DNS name resolves to a private address (DNS rebinding included) → left to `global_fetch_strictly_public`; if the platform flag does not cover a case, this is a theoretical SSRF. Accepted for v1. A link write yields only the four parsed values.
- The preview returns raw response bytes → since issue [#7](https://github.com/andrewconnell/slingshot/issues/7), `/api/og-preview` returns up to 512 KiB of a fetched response's bytes, as a data URL, from any URL that passes the per-hop checks, on demand and without writing a link. Where the residual above applies, a caller could read back an internal endpoint's response if it is a PNG, JPEG, GIF or WebP whose first bytes match its `Content-Type`. Any other response (HTML, JSON, text, SVG) is never returned: a `Content-Type` that is not one of the four is refused before the body is read, and a body whose first bytes do not match its `Content-Type` is refused after the read. The caller must hold an OAuth token from an allow-listed identity or an API token of the account. Accepted for v1 on the same grounds as the residual.
- Cloudflare changes the flag's behavior → re-check the compatibility-flag docs when the compatibility date moves.

Follow-Up Actions:

- None for v1. Revisit the residual if the platform offers a resolve-and-pin fetch.

## Amendments

- 2026-12-13, issue [#7](https://github.com/andrewconnell/slingshot/issues/7): the link editor's preview fetches OpenGraph images under this policy. The Preview image rule was added, and the Implementation Outline, Positive Impacts and Risks were updated in place. The page fetch is unchanged.
- 2026-12-14, issue [#9](https://github.com/andrewconnell/slingshot/issues/9) (link health, ADR [0027](0027-link-health-is-checked-hourly-in-batches.md)). The policy is unchanged; the Implementation Outline and the Manual redirects rule were updated in place. What changed:
  - **One shared hop loop.** The redirect loop is `followHops` in `packages/admin/src/og/fetch.ts`, shared by the OpenGraph fetch and the link health probe (`packages/admin/src/health/probe.ts`). Every hop is still checked with `isFetchableUrl`, with manual redirects, at most 5, no cookies and the same `User-Agent`. `followHops` returns the first non-redirect response of any status, or a failure; `fetchFinal` maps that to the OpenGraph reasons as before, so the page fetch and the preview image behave as before.
  - **The probe maps failures its own way.** The OpenGraph fetch still refuses an unparsable `Location` like a blocked URL. The probe records it, and a redirect with no `Location`, as `bad_redirect`. Either way, no request goes to that `Location`. Only the probe turns on loop detection (`redirect_loop`), and its timeout is 10 s for the whole chain instead of 5 s.

## References

- Issue: [#4](https://github.com/andrewconnell/slingshot/issues/4)
- PR: [#18](https://github.com/andrewconnell/slingshot/pull/18)
- Code: `packages/admin/src/og/fetch.ts`, tests in `packages/admin/test/og.test.ts`
- Related ADRs: [0013](0013-admin-sign-in-is-an-oauth-server-with-an-allow-list.md), [0014](0014-admin-writes-go-through-services-with-kv-write-through-and-reconcile.md), [0027](0027-link-health-is-checked-hourly-in-batches.md)
