# @andrewconnell/slingshot-redirect

The `slingshot-redirect` Worker serves the shortlink domains: it looks up each slug in KV, falls back to D1 on a miss, redirects, and records the click to Analytics Engine. It contains no auth code and no framework: a plain `fetch` handler keeps the bundle and cold start small.

## What it serves

Slugs are case-sensitive and never changed or folded. The hostname is normalized with core's `normalizeHostname` (lowercase, no trailing dot) before any key, query, cache key or event. Only `GET` and `HEAD` are served; any other method answers `405` with `Allow: GET, HEAD`.

| Path | Response |
| --- | --- |
| `/` | `302` to the domain's root destination, else the domain fallback |
| `/{slug}` | The link's redirect status (`301`, `302`, `307`, `308`; default `302`) to the destination with UTMs and the request query merged in. Before `startsAt` or after `expiresAt` with no `expiredDestination`: the domain fallback. After `expiresAt` with one: `302` to it. For a link-preview bot on a link with passthrough on and an `og.title`: an HTML page of OpenGraph tags instead of the redirect |
| `/{slug}+` | Preview page for a live link: destination, title, description, image, creation date and the QR code, with JSON-LD. JSON when `Accept` lists `application/json` and not `text/html` (parameters ignored). `X-Robots-Tag: noindex`, `Vary: Accept` |
| `/{slug}+qr` | SVG QR code that encodes the short URL (`https://<hostname>/<slug>`), so a scan counts as a click. `Cache-Control: public, max-age=86400` |
| `/.well-known/api-catalog` | RFC 9727 linkset that points at the admin Worker, built from `CLOUDFLARE_WORKER_ADMIN_HOSTNAME`. `404` while that var is empty or not a hostname |
| `/.well-known/ai-catalog.json` | The AI catalog (AI Catalog v0.9, ARD-compatible) that points at the admin Worker's MCP server card and OpenAPI description, built from `CLOUDFLARE_WORKER_ADMIN_HOSTNAME` with core's `aiCatalog`: the same document the admin host serves. `application/json`, `access-control-allow-origin: *`. `404` while that var is empty or not a hostname. See ADR [0023](../../docs/adrs/0023-agent-discovery-documents-are-one-ai-catalog-built-in-core.md) |
| `/.well-known/ard.json` | The same AI catalog at ARD's primary path. `404` while `CLOUDFLARE_WORKER_ADMIN_HOSTNAME` is empty or not a hostname |
| other `/.well-known/*` | Plain `404`, no fallback, no event |
| a path that is not a valid slug (`/a/b`, `/a%2Bb`) | Treated as an unknown slug: domain fallback |

The preview and QR of an unknown, scheduled or expired-without-destination link answer a plain `404`, with no fallback and no event. Every response is `Cache-Control: no-store` except the QR SVG, so edits, schedules and expiry take effect on the next request, even for `301` and `308`. The domain fallback is a `302` to its URL, or a plain `404`.

Failures: a D1 error answers `503` with `Retry-After: 30`, uncached and with no event. A KV read error is treated as a miss, and Cache API errors are ignored.

## Verify hostname

When `CLOUDFLARE_WORKER_REDIRECT_VERIFY_HOSTNAME` is a hostname, a request to it is answered as the domain in its `x-slingshot-host` header. A missing or invalid header, or one that names the verify hostname itself, is a plain `404`. On any other hostname the header is ignored. A verifying request records no event, keys every KV, Cache API and D1 lookup by the target domain (the same keys a real request for that domain uses), and builds the preview `shortUrl` from the target. Every verifying answer is `Cache-Control: no-store` with `Vary: x-slingshot-host`, the QR code included. The hostname must never be a live shortlink domain. See ADR [0017](../../docs/adrs/0017-cutover-verification-through-a-redirect-verify-hostname.md).

## Lookup order

1. KV: key `link:<hostname>:<slug>`. A value that does not parse, or has an unknown `v`, is a miss.
1. Cache API not-found entry for the host and slug. A hit answers the domain fallback with no D1 query.
1. D1. A found row is written back to KV for 14 days (`LINK_KV_TTL_SECONDS`) in `ctx.waitUntil`, and a failed write is logged and ignored. A row that cannot produce a valid record is served as not-found, logged with its link id, cached as not-found, and never written to KV.

Unknown slugs and unknown hostnames are cached in the Cache API for 120 seconds, never in KV. The domain record (fallback and root destination) uses the same order under `domain:<hostname>`. A link that exists only in D1 therefore waits out the not-found TTL; the admin Worker writes new and edited links to KV directly. See ADR [0010](../../docs/adrs/0010-kv-link-records-are-a-versioned-disposable-cache.md) for the record rules.

A link is active from `startsAt` inclusive to `expiresAt` exclusive, evaluated against the current time on every request. Stored dates are ISO 8601 with an offset; anything else makes the record unservable.

## Query merge

Precedence, lowest to highest: the destination's own query, the link's UTMs (`utm_source`, `utm_medium`, `utm_campaign`, `utm_term`, `utm_content`), then the request query. A key set at a higher level replaces every value of that key below it. When no key collides with the destination's own query, the new pairs are appended to its raw text, so its encoding and fragment are kept exactly. Expiry, root and fallback redirects get no UTMs and no request query.

## Events

Each click and each not-found request writes one Analytics Engine data point with `writeDataPoint`, after the response is built and never awaited. The layout lives in core `events.ts`.

| Field | Value |
| --- | --- |
| `hostname` | Normalized hostname (also the index, truncated to 96 bytes) |
| `path` | The slug for a valid link path, else the raw pathname without its leading slash, truncated to 256 characters |
| `linkId` | The matched link, empty when none matched |
| `outcome` | `redirect`, `expired`, `passthrough` or `not-found` |
| `country` | Two-letter country from Cloudflare |
| `referrerHost` | Hostname of the referrer only |
| `browser`, `os`, `device` | Coarse classes parsed from the user agent |
| `bot` | `human`, `preview`, `search` or `other` |

The admin Worker's nightly roll-up reads these events back into D1: an event with a `linkId`, outcome `redirect` or `expired`, and bot class `human` counts as a click, and a `not-found` event with no `linkId` counts as a not-found hit of any client (see [`packages/admin/README.md`](../admin/README.md#scheduled-jobs) and ADR [0026](../../docs/adrs/0026-the-nightly-roll-up-replaces-each-day-from-analytics-engine.md)). `passthrough` events and bot traffic are not clicks.

An event stores no IP address, no full user agent, no full referrer URL and no query string. `/`, preview, QR, `/.well-known/*`, `405` and `503` write no event. `console.*` calls carry only fixed messages and link or domain ids. Invocation logs are off for this Worker, because they would store the client IP and user agent headers (see ADR [0012](../../docs/adrs/0012-no-invocation-logs-on-either-worker.md)).

## Bots

The case-insensitive substring lists are in `src/ua.ts`: `SEARCH_CRAWLERS`, `PREVIEW_BOTS` and `OTHER_BOTS`, checked in that order. An empty or missing user agent is `other`. OpenGraph passthrough is served only to the `preview` class, never to a search crawler, and only when the link is active, has passthrough on and has an `og.title`; otherwise the bot gets the normal redirect.

## Configuration

| Name | Kind | Description |
| --- | --- | --- |
| `CLOUDFLARE_WORKER_ADMIN_HOSTNAME` | var | The admin Worker's hostname for the api-catalog. `cloudflare.config.ts` reads it from the environment at build time; empty when unset |
| `CLOUDFLARE_WORKER_REDIRECT_VERIFY_HOSTNAME` | var | Optional. A hostname that serves the domain named in the `x-slingshot-host` request header, so the CLI can verify a domain before its DNS moves. CI fills it in at deploy only when the GitHub secret is set; empty turns it off. Keep it unset outside cutovers |
| `DB` | D1 binding | The `slingshot` database, source of truth |
| `LINKS` | KV binding | Link and domain records, a disposable cache |
| `EVENTS` | Analytics Engine binding | Dataset `slingshot_events` |

`cloudflare.config.ts` reads the D1 and KV ids from the environment at build time, through `scripts/instance-values.mts`, and falls back to `PLACEHOLDER_SET_BY_BOOTSTRAP`. The deploy workflow sets them. The config declares no domains: shortlink hostnames are attached as Workers Custom Domains (see ADR [0011](../../docs/adrs/0011-shortlink-hostnames-are-custom-domains-outside-wrangler-config.md)).

Logs can be exported over OpenTelemetry. The config sets `destinations` only when the optional GitHub secret `CLOUDFLARE_OBSERVABILITY_LOGS_DESTINATION` names a Logs destination created in the Cloudflare dashboard. Only application logs are exported; invocation logs and traces stay off (ADR [0012](../../docs/adrs/0012-no-invocation-logs-on-either-worker.md)). Setting up the destination is described in [`docs/setup.md`](../../docs/setup.md#export-logs).

After any change to a binding or var in `cloudflare.config.ts`, regenerate the types:

```shell
npm run types -w packages/redirect
```

They are written to `.cloudflare/types/`, which is gitignored. `npm run typecheck` regenerates them first. `npm run build -w packages/redirect` bundles the Worker into `.cloudflare/output/`.
