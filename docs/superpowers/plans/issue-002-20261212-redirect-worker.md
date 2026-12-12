# Redirect Worker Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the `slingshot-redirect` Worker: exact, case-sensitive slug lookup (KV, then D1, written back to KV), not-found caching and domain fallbacks, per-request scheduling and expiry, UTM and query merging, privacy-safe Analytics Engine events, the `+` preview page and `+qr` SVG, OpenGraph passthrough for link-preview bots, `/.well-known/api-catalog`, and its release-gated deploy workflow.

**Architecture:** A plain module-format `fetch` handler (no framework) in `packages/redirect`, split into small modules: `store.ts` (KV read-through and the Cache API not-found cache), `resolve.ts` (scheduling, expiry, query merge), `ua.ts` and `events.ts` (classification and Analytics Engine), `html.ts`, `preview.ts`, `qr.ts`, `responses.ts`. Everything both Workers must agree on lives in `packages/core`: the KV record shape and its parsers, hostname normalization, the D1 lookups and row-to-record mappers, the Analytics Engine event layout, and the api-catalog builder. The Worker binds no route; hostnames are attached as Workers Custom Domains by the CLI (issue #5), so any hostname with a `domain` row in D1 is served without a redeploy.

**Tech Stack:** TypeScript (strict), Cloudflare Workers, KV, D1, Cache API, Analytics Engine, Vitest with `@cloudflare/vitest-plugin`, `uqr` for QR SVGs. Planned against the installed `wrangler` 4.173.1, `@cloudflare/vitest-plugin` 1.11.3, `vitest` 5.1.2, `@cloudflare/workers-types` 5.20261210.1, and `uqr` 0.1.3 (MIT, zero dependencies, `renderSVG(data, { ecc, border, pixelSize })`).

**Spec:** `docs/superpowers/specs/issue-1066-20261212-slingshot-shortlinks-design.md`, sections "Redirect Worker", "Storage", "Telemetry", "Constraints" (privacy), "Deployment and instance configuration". Issue: #2.

## Global Constraints

- Public repo, MIT. No Cloudflare account, zone, D1 or KV id, route, `zone_name`, or instance hostname in any tracked file; Wrangler ids stay `PLACEHOLDER_SET_BY_BOOTSTRAP`; instance values come from GitHub vars and secrets at deploy time. The spec's own domains (`aconn.me`, `vtns.io`, `links.example.com` style examples) may appear in tests and docs. Never link into the private `andrewconnell.com` repo.
- No task runs `wrangler deploy` (with or without `--dry-run`), `wrangler versions deploy`, `wrangler secret put`, anything with `--remote`, or changes live GitHub or Cloudflare settings. Tests run locally in the Workers Vitest pool (Miniflare) or `node --test`. No test reaches a real third party.
- TypeScript only, `strict: true`. Repo tooling is `.mts` under `scripts/` with an `if (import.meta.main)` guard. Data from KV, D1, request headers and env vars is `unknown` or a declared interface, narrowed before use.
- Coverage thresholds stay 100 in every package. Workers packages use the istanbul provider, so the only allowed hint is `/* istanbul ignore next -- @preserve */`, and only on a genuinely unreachable guard with a comment saying why.
- Slugs are case-sensitive everywhere: never lowercase, fold or normalize a slug. Hostnames are always normalized with core's `normalizeHostname` before any key, query, cache key or event.
- Privacy: no IP address, full user agent, full referrer URL, or request query string is stored anywhere (Analytics Engine, KV, logs). `console.*` calls carry only fixed messages and link or domain ids.
- No auth code in `packages/redirect`.
- Workflow rules (ADR 0007/0008): third-party actions SHA-pinned with `# vX.Y.Z` and recorded in `actions.lock` (`npm run actions:lock`, then `npm run actions:lock:verify`); top-level `permissions: contents: read`; `defaults.run.shell: bash`; `${{ }}` reaches `run:` only through `env:`; local actions as `./.github/actions/<name>`. Must pass `npm run lint:workflows` and `npm run lint:workflows:security`.
- Markdown prose is unwrapped (one line per paragraph); ordered lists use `1.` on every item; a domain or URL in prose that is not a link is inline code.
- Commits: Conventional Commits, title at most 50 characters, no emoji, bullet body (lowercase first, wrapped at 72), footer `related #2` (`closes #2` only on Task 10's commit), then `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Commit with `git commit --no-gpg-sign` (signing is broken; approved).
- Every task ends green on, as applicable: `npm run typecheck`, `npm test`, `npm run typecheck:scripts`, `npm run test:scripts`, `npm run lint:workflows`, `npm run lint:workflows:security`, `npm run actions:lock:verify`.

## Decisions this plan makes (check before executing)

1. **Invalid KV records cannot hot-loop.** A KV value that fails to parse (bad JSON, unknown `v`, bad field) is treated as a miss and rebuilt from D1. The rebuilt record is written to KV only if `parseLinkRecord` accepts it. A D1 row that cannot produce a valid record is served as not-found, logged once per miss with its link id, cached in the Cache API not-found cache, and never written to KV, so the next request costs one KV read and one cache read, no D1 query and no KV write.
1. **Nested `utm`/`og` keys are tolerated.** `parseLinkRecord` drops unknown keys inside `utm` and `og` (as it already does at the top level) instead of rejecting the record, and omits `utm`/`og` when nothing known is left. A known key with a non-string value still rejects. This keeps additive changes backward-compatible.
1. **KV record versioning rule.** Adding an optional field keeps `v: 1`; removing, renaming or changing the meaning of a field bumps `v`, and readers treat an unknown `v` as a miss. Because the redirect Worker also writes records, it must understand a new `v` before the admin Worker writes it (deploy redirect first).
1. **Preview data comes from the KV record, not D1.** `LinkRecord` grows two optional fields, `title` and `createdAt` (additive within `v: 1`, per the rule above). Nothing has been deployed, so no existing record lacks them; the admin Worker (issue #4) writes them from day one by using core's `linkRecordFromRow`.
1. **Hostname normalization** lives in core: `normalizeHostname` lowercases and strips one trailing dot (`ACONN.me.` → `aconn.me`). `kvLinkKey`/`kvDomainKey` call it, the D1 lookups call it, and the Worker normalizes once per request. The admin Worker must store hostnames in this form (punycode, lowercase, no trailing dot).
1. **`worker-configuration.d.ts` drift check:** each Worker package gets `types:check` (`wrangler types ... --check`), run first by its `typecheck` script, so CI's `test-packages` fails when bindings change without regenerating. The redirect Worker's types use `--strict-vars=false` so string vars type as `string`.
1. **No framework in the redirect Worker.** A plain `fetch` handler keeps the bundle and cold start minimal; Hono stays on the admin side.
1. **Lookup order:** KV → Cache API not-found entry → D1. New and edited links are written to KV by the admin Worker, so a cached not-found never blocks a new link that reached KV; only a link that exists in D1 alone waits out the not-found TTL. **Not-found TTL: 120 seconds** (the spec's "a few minutes", low end). Unknown hostnames are cached the same way. Cache keys: `https://<hostname>/.slingshot/not-found/<link|domain>/<encodeURIComponent(slug)>`.
1. **KV write-back TTL** is `LINK_KV_TTL_SECONDS = 1209600` (14 days) in core, used by both Workers. The write runs in `ctx.waitUntil` and a failed write is logged and ignored.
1. **Query-string merge:** precedence is destination's own query < link UTMs (`utm_source`, `utm_medium`, `utm_campaign`, `utm_term`, `utm_content`) < request query. A key set by a higher level replaces every value of that key below it. When no key collides with the destination's own query, the new pairs are appended to the destination's raw text, so its original encoding and fragment are preserved byte-for-byte (cutover verification compares `Location` exactly).
1. **Status codes:** the link's status (301/302/307/308, default 302 from D1) for active links; 302 for the destination after expiry, the root destination and the fallback redirect. Expiry, root and fallback redirects get no UTMs and no request query. Every response is `Cache-Control: no-store` except the QR SVG (`public, max-age=86400`, since it encodes only the immutable short URL), so edits, schedules and expiry take effect on the next request even for 301/308.
1. **Scheduling boundaries:** a link is active from `startsAt` inclusive to `expiresAt` exclusive; both are evaluated per request against `Date.now()`.
1. **Link-preview bots and the bot flag.** Case-insensitive substring lists in `ua.ts`. Search crawlers (checked first, never get passthrough): `googlebot`, `bingbot`, `applebot`, `duckduckbot`, `yandexbot`, `baiduspider`, `slurp`. Link-preview bots: `slackbot`, `slack-imgproxy`, `discordbot`, `twitterbot`, `facebookexternalhit`, `facebot`, `linkedinbot`, `skypeuripreview`, `microsoftpreview`, `telegrambot`, `whatsapp`, `mastodon`, `cardyb`, `redditbot`, `embedly`, `pinterestbot`. iMessage sends a `facebookexternalhit`/`Twitterbot` UA and is covered. Other automation (`bot`, `crawl`, `spider`, `curl`, `wget`, `python-requests`, `httpclient`, `okhttp`, `go-http-client`, `headless`) and an empty or missing UA are `other`. The event's bot flag is one of `human`, `preview`, `search`, `other`.
1. **Passthrough** is served only when the link is active, `ogPassthrough` is on, `og.title` is set, and the UA class is `preview`. Without an `og.title` the bot gets the normal redirect and reads the destination's own tags.
1. **Analytics Engine events** are written with `writeDataPoint` (non-blocking, never awaited) after the response is built. Layout lives in core `events.ts` for the roll-up (issue #9): blobs in `EVENT_BLOBS` order (`hostname`, `path`, `linkId`, `outcome`, `country`, `referrerHost`, `browser`, `os`, `device`, `bot`), `doubles: [1]`, `indexes: [hostname]` (truncated to 96 bytes), `path` truncated to 256 characters. Outcomes: `redirect`, `expired`, `passthrough`, `not-found`. `path` is the slug for a parsed link path, otherwise the raw pathname without its leading slash (never the query). No event for `/`, preview, QR, `/.well-known/*`, 405 or 503.
1. **Invocation logs are off on the redirect Worker too** (`[observability.logs] invocation_logs = false`): Workers Logs invocation logs capture request headers, which carry the client IP and full user agent. Observability and application logs stay on.
1. **Custom Domains, not routes.** `wrangler.toml` declares no `route`/`routes` and keeps `workers_dev = false`; Cloudflare documents that Wrangler then leaves dashboard- or API-managed routes and domains alone on deploy. The CLI (issue #5) attaches each hostname as a Workers Custom Domain with the operator's token; the Worker serves any hostname that has a `domain` row and answers a plain 404 for others. The deploy token therefore needs no zone permissions.
1. **api-catalog** points at the admin host from the var `CLOUDFLARE_WORKER_ADMIN_HOSTNAME` (registry name and Worker binding name per R5), passed with `wrangler deploy --var`; `wrangler.toml` carries an empty default and the endpoint answers 404 until it is a valid hostname. The admin paths are fixed in core `ADMIN_PATHS` (`/api`, `/openapi.json`, `/mcp`, `/.well-known/mcp/server-card.json`) as the contract issues #3 and #4 serve; `apiCatalog()` in core is reused by the admin's own `/.well-known/api-catalog`. `/.well-known/ai-catalog.json` is issue #8; until then every other `/.well-known/*` path (and nested ones) is a plain 404 with no fallback and no event.
1. **Unhappy paths:** a D1 error answers 503 with `Retry-After: 30`, uncached and without an event; a KV read error is treated as a miss; Cache API errors are ignored. Methods other than GET and HEAD answer 405 with `Allow: GET, HEAD`. A path `parsePath` rejects (`/a/b`, `/a%2Bb`) is an unknown slug: event plus domain fallback. Preview and QR for an unknown, scheduled or expired-without-destination link answer a plain 404 with no fallback and no event. The preview of an expired link with a destination shows that destination without the original OpenGraph description and image.
1. **Preview page:** HTML with destination, title (`record.title ?? og.title`), description, image (http/https only), creation date and the `+qr` image, plus JSON-LD `WebPage` (`url` short URL, `name`, `description`, `dateCreated`, `image`, `significantLink` destination). JSON when `Accept` contains `application/json` and not `text/html`. `X-Robots-Tag: noindex` and `Vary: Accept`; links are not enumerable, so previews stay out of search indexes.
1. **QR library:** `uqr` (`renderSVG(shortUrl, { ecc: 'M', border: 2 })`) encoding `https://<hostname>/<slug>`, the short URL, so scans count as clicks.
1. **Deploy workflow** `deploy-slingshot-redirect.yml`: release-gated; path-gated to `packages/redirect/**`, `packages/core/**`, root `package.json` and `package-lock.json` (the release commit changes only those, so leaving them out would mean a release never deploys) and itself, with `!**/*.md`; job-level `if: vars.CI_DEPLOY_ENABLED == 'true'` so forks and an unbootstrapped instance skip instead of failing; `actions/setup-node` inline without an npm cache (a deploy must not restore a cache a PR run wrote); `scripts/fill-instance-ids.mts` substitutes the D1 and KV ids from vars; `npx wrangler` from the lockfile (no third-party deploy action). It never applies D1 migrations; the admin deploy (issue #4) owns them, so the redirect Worker answers 503 on D1 misses until the schema exists, which is harmless because no hostname is attached before issue #5.
1. **Slug rules unchanged** (plan issue-001 decision 6). The short.io slug inventory (spec "Slug inventory") has not run; issue #5's inventory may force a routing change (multi-segment paths, `+`, leading dots, non-ASCII) after this Worker ships.
1. **Seams for other issues:** the admin Worker (#4) writes and deletes `link:` and `domain:` KV records with `linkRecordFromRow`/`domainRecordFromRow` and `LINK_KV_TTL_SECONDS`, stores dates as ISO 8601 with an offset (anything else fails closed here), and applies migrations; the roll-up (#9) reads blobs by `EVENT_BLOBS`; OpenTelemetry export is #9; OpenGraph fetching is #4.

## Review Focus

1. A slug requested in another case (`/7ypfm7` when only `/7YpFM7` exists) must miss, never serve the other link → Task 5 test "case variant falls back"; Task 2 test returns each case variant's own row.
1. A request host in upper case or with a trailing dot (`AConn.ME.`) must find the same link and the same cache entries → Task 1 `normalizeHostname` tests; Task 5 test "upper-case host with trailing dot redirects".
1. A destination that already has a query, odd percent-encoding or a fragment must keep its exact text when UTMs and request params are added → Task 5 `mergeQuery` cases 1–3.
1. A link row that can never be served must not turn into a KV-write and D1-read loop → Task 4 test "unservable row is not written and not re-queried".
1. A title or OpenGraph value containing `"`, `<`, `&` or `</script>` must not break out of the passthrough or preview HTML or the JSON-LD block → Task 7 escaping test; Task 8 JSON-LD breakout test.

---

### Task 1: core link and domain records

**Files:**
- Modify: `packages/core/src/types.ts`, `packages/core/src/kv.ts`, `packages/core/src/index.ts`, `packages/core/package.json`
- Test: `packages/core/test/records.test.ts`, `packages/core/test/kv.test.ts`

**Interfaces:**
- Produces:
  - `LinkRecord` gains `title?: string` and `createdAt?: string` (ISO 8601 with offset, validated like `startsAt`).
  - `parseLinkRecord(json: unknown): LinkRecord | null`: unchanged signature; unknown keys inside `utm`/`og` are dropped; `utm`/`og` omitted when empty after dropping.
  - `parseDomainRecord(json: unknown): DomainRecord | null`
  - `normalizeHostname(hostname: string): string`
  - `LINK_KV_TTL_SECONDS = 1209600` (exported from `kv.ts`)
  - `packages/core/package.json` gets `"exports": { ".": "./src/index.ts" }` so other packages import `@andrewconnell/slingshot-core`.

- [ ] **Step 1: Write the failing tests** in `records.test.ts`:
  - the "round-trips a full record" input adds `title: 'T'` and `createdAt: '2026-01-01T00:00:00.000Z'` and still round-trips.
  - add to the null table: `['numeric title', { title: 5 }]`, `['non-date createdAt', { createdAt: 'yesterday' }]`, `['rollover createdAt', { createdAt: '2026-02-30T00:00:00Z' }]`.
  - remove `unknown utm key`, `__proto__ utm key` and `__proto__ og key` from the null table; add `it('drops unknown nested keys')`: `{ utm: { source: 'a', id: 'x' } }` → `utm` equals `{ source: 'a' }`; `{ utm: { id: 'x' } }` → result has no own `utm` property; `{ og: JSON.parse('{"__proto__":"x","title":"T"}') }` → `og` equals `{ title: 'T' }`, `Object.getPrototypeOf(out.og)` is `Object.prototype`, and `({} as Record<string, unknown>).title` is `undefined`. Keep `numeric utm value` and `numeric og title` in the null table.
  - `describe('parseDomainRecord')`: `{ v: 1, id: 'dom_1', fallback: { kind: 'not-found' } }` round-trips as a fresh object; `{ v: 1, id: 'dom_1', rootDestination: 'https://example.com/', fallback: { kind: 'redirect', url: 'https://example.com/404' } }` round-trips; unknown top-level keys and `{ kind: 'not-found', url: 'x' }` extra keys are dropped; null for `v: 2`, missing `id`, `rootDestination: 'ftp://x.test/'`, missing `fallback`, `fallback: { kind: 'other' }`, `fallback: { kind: 'redirect' }`, `fallback: { kind: 'redirect', url: 'javascript:alert(1)' }`, and each of `null`, `'x'`, `[]`.
- [ ] **Step 2: Write the failing tests** in `kv.test.ts`: `normalizeHostname('ACONN.me.')` → `'aconn.me'`; `normalizeHostname('aconn.me')` → `'aconn.me'`; `normalizeHostname('Aka.CodeDeployGo.Live')` → `'aka.codedeploygo.live'`; `kvLinkKey('ACONN.me.', '7YpFM7')` → `'link:aconn.me:7YpFM7'`; `kvDomainKey('aconn.me.')` → `'domain:aconn.me'`; `LINK_KV_TTL_SECONDS` is `1209600`.
- [ ] **Step 3: Run** `npm test -w packages/core`: FAIL (missing exports and new behavior).
- [ ] **Step 4: Implement.** `pickStrings` skips unknown keys instead of returning null; `parseLinkRecord` deletes `utm`/`og` when the picked object is empty. `parseDomainRecord` mirrors `parseLinkRecord`'s style with `isHttpUrl`. `normalizeHostname` = lowercase, then strip one trailing `.`. Add this comment above `LinkRecord`: "Versioning: adding an optional field keeps v: 1. Removing, renaming or changing the meaning of a field bumps v, and readers treat an unknown v as a cache miss. The redirect Worker writes records too, so it must understand a new v before the admin Worker writes one." Export the new names from `index.ts`.
- [ ] **Step 5: Run** `npm test -w packages/core && npm run typecheck -w packages/core`: PASS, coverage 100.
- [ ] **Step 6: Commit** `feat(core): grow KV records for the preview page`, footer `related #2`.

### Task 2: core D1 lookups and record mappers

**Files:**
- Create: `packages/core/src/d1.ts`, `packages/core/test/d1-lookups.test.ts`
- Modify: `packages/core/src/index.ts`

**Interfaces:**
- Consumes: `parseLinkRecord`, `parseDomainRecord`, `normalizeHostname` (Task 1).
- Produces:
  - `interface LinkRow { id: string; destination: string; title: string | null; status: number; utm_source: string | null; utm_medium: string | null; utm_campaign: string | null; utm_term: string | null; utm_content: string | null; starts_at: string | null; expires_at: string | null; expired_destination: string | null; og_title: string | null; og_description: string | null; og_image: string | null; og_site_name: string | null; og_title_override: string | null; og_description_override: string | null; og_image_override: string | null; og_site_name_override: string | null; og_passthrough: number; created_at: string }`
  - `interface DomainRow { id: string; root_destination: string | null; fallback_kind: string; fallback_url: string | null }`
  - `findLinkRow(db: D1Database, hostname: string, slug: string): Promise<LinkRow | null>`: selects exactly the `LinkRow` columns from `link JOIN domain ON domain.id = link.domain_id WHERE domain.hostname = ?1 AND link.slug = ?2`, binding `normalizeHostname(hostname)` and the slug unchanged. The SQL text contains `FROM link`.
  - `findDomainRow(db: D1Database, hostname: string): Promise<DomainRow | null>`: `... FROM domain WHERE hostname = ?1`.
  - `linkRecordFromRow(row: LinkRow): LinkRecord | null`: builds `{ v: 1, id, destination, status, ogPassthrough: og_passthrough === 1, createdAt }`, adds `title`, `startsAt`, `expiresAt`, `expiredDestination` when non-null, `utm` from the non-null `utm_*` columns, `og` from `override ?? fetched` per field (`siteName` from `og_site_name*`), then returns `parseLinkRecord(built)`.
  - `domainRecordFromRow(row: DomainRow): DomainRecord | null`: `fallback` is `{ kind: 'redirect', url: fallback_url }` when `fallback_kind === 'redirect'`, else `{ kind: 'not-found' }`; `rootDestination` when non-null; returns `parseDomainRecord(built)`.

- [ ] **Step 1: Write the failing tests** (seed `account`, two `domain` rows `aconn.me` and `vtns.io`, and links with explicit ids in a `beforeAll`):
  - `findLinkRow(db, 'aconn.me', '7YpFM7')` and `(db, 'aconn.me', '7ypfm7')` return their own rows (different destinations); `(db, 'AConn.ME.', '7YpFM7')` returns the first; an unknown slug and a slug that exists only on `vtns.io` return `null`.
  - `linkRecordFromRow` of a minimal row equals `{ v: 1, id, destination, status: 302, ogPassthrough: false, createdAt }` with no `title`, `utm` or `og` keys; `utm_source = 'linkedin'`, `utm_medium = 'social'` give `utm` equal to `{ source: 'linkedin', medium: 'social' }`; `og_title = 'Fetched'`, `og_title_override = 'Mine'`, `og_description = 'D'` give `og` equal to `{ title: 'Mine', description: 'D' }`; `og_passthrough = 1` gives `ogPassthrough: true`; `destination = 'ftp://example.com/'` gives `null`; `starts_at = '2026-01-01 00:00:00'` gives `null`.
  - `findDomainRow` + `domainRecordFromRow`: a not-found domain gives `{ v: 1, id, fallback: { kind: 'not-found' } }`; a redirect domain gives the redirect fallback; `root_destination` maps to `rootDestination`; `fallback_kind = 'redirect'` with `fallback_url = 'ftp://x.test/'` gives `null`; an unknown hostname gives `null`.
- [ ] **Step 2: Run** `npm test -w packages/core`: FAIL (module missing).
- [ ] **Step 3: Implement** `d1.ts` with `db.prepare(sql).bind(...).first<LinkRow>()` and export everything from `index.ts`.
- [ ] **Step 4: Run** `npm test -w packages/core && npm run typecheck -w packages/core`: PASS, coverage 100.
- [ ] **Step 5: Commit** `feat(core): add D1 link and domain lookups`, `related #2`.

### Task 3: Redirect Worker wiring and the api-catalog

**Files:**
- Create: `packages/core/src/discovery.ts`, `packages/core/test/discovery.test.ts`, `packages/redirect/src/responses.ts`, `packages/redirect/test/helpers.ts`, `packages/redirect/test/well-known.test.ts`
- Modify: `packages/redirect/package.json`, `packages/redirect/wrangler.toml`, `packages/redirect/worker-configuration.d.ts` (regenerated), `packages/redirect/src/index.ts`, `packages/redirect/test/index.test.ts`, `packages/admin/package.json`, `packages/core/src/index.ts`, `package-lock.json`

**Interfaces:**
- Produces (core `discovery.ts`):
  - `ADMIN_PATHS = { api: '/api', openapi: '/openapi.json', mcp: '/mcp', mcpServerCard: '/.well-known/mcp/server-card.json' } as const`
  - `API_CATALOG_CONTENT_TYPE = 'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"'`
  - `isHostname(value: string): boolean`: true only for a lowercase ASCII DNS name with at least two labels, each 1–63 of `a-z 0-9 -` not starting or ending with `-`, total at most 253.
  - `apiCatalog(adminHostname: string): { linkset: Array<{ anchor: string; 'service-desc': Array<{ href: string; type: string }> }> }`
- Produces (redirect `responses.ts`): `notFound(): Response` (404, `content-type: text/html; charset=utf-8`, `cache-control: no-store`, `x-robots-tag: noindex`, body `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Not found</title></head><body><h1>Not found</h1></body></html>`), `methodNotAllowed(): Response` (405, `allow: GET, HEAD`, `cache-control: no-store`), `json(body: unknown, headers?: HeadersInit): Response` (`content-type: application/json; charset=utf-8`, `cache-control: no-store`, then `headers`).
- Produces (redirect `test/helpers.ts`): `freshHost(): string` (`<8 random hex>.example.test`), `testEnv(overrides?: Partial<Env>): { env: Env; points: AnalyticsEngineDataPoint[]; queries: { link: number; domain: number } }` (spreads `env` from `cloudflare:workers`, sets `CLOUDFLARE_WORKER_ADMIN_HOSTNAME: 'links.example.com'`, a fake `EVENTS` whose `writeDataPoint` pushes into `points`, and a `DB` proxy whose `prepare` counts SQL containing `FROM link` into `queries.link` and other SQL containing `FROM domain` into `queries.domain`, then applies `overrides`), and `call(url: string, init?: RequestInit, overrides?: Partial<Env>): Promise<{ res: Response; points: AnalyticsEngineDataPoint[]; queries: { link: number; domain: number } }>` (imports the default export from `../src/index`, runs `fetch(new Request(url, init), env, ctx)` with `createExecutionContext()`, then `waitOnExecutionContext(ctx)`).

- [ ] **Step 1: Package wiring.** In `packages/redirect/package.json` add `"dependencies": { "@andrewconnell/slingshot-core": "*" }`; set scripts `"types": "wrangler types --include-runtime=false --strict-vars=false"`, `"types:check": "wrangler types --include-runtime=false --strict-vars=false --check"`, `"typecheck": "npm run types:check && tsc --noEmit && tsc --noEmit -p tsconfig.node.json"`. In `packages/admin/package.json` add `"types:check": "wrangler types --include-runtime=false --check"` and prefix its `typecheck` with `npm run types:check && `. Run `npm install` (updates `package-lock.json`).
- [ ] **Step 2: `wrangler.toml`.** Add, after `[observability]`, a comment and `[observability.logs]` `invocation_logs = false` (comment: invocation logs store request headers, which carry the client IP and full user agent). Add at the end `[vars]` `CLOUDFLARE_WORKER_ADMIN_HOSTNAME = ""` with a comment that CI sets it with `wrangler deploy --var` and that the api-catalog answers 404 while it is empty. No routes. Run `npm run types -w packages/redirect`, then `npm run types:check -w packages/redirect` (prints that the types are up to date) and `npm run types:check -w packages/admin` (same).
- [ ] **Step 3: Write the failing tests.** `discovery.test.ts`: `apiCatalog('links.example.com')` deep-equals
  ```json
  { "linkset": [
    { "anchor": "https://links.example.com/api",
      "service-desc": [{ "href": "https://links.example.com/openapi.json", "type": "application/vnd.oai.openapi+json" }] },
    { "anchor": "https://links.example.com/mcp",
      "service-desc": [{ "href": "https://links.example.com/.well-known/mcp/server-card.json", "type": "application/json" }] } ] }
  ```
  and `isHostname` is true for `links.example.com`, `a.b`; false for `''`, `localhost`, `Links.example.com`, `links.example.com.`, `-a.example.com`, `a_b.example.com`, `links.example.com/x`, a 64-character label. `well-known.test.ts` (via `call`): GET `https://aconn.me/.well-known/api-catalog` → 200, `content-type` equals `API_CATALOG_CONTENT_TYPE`, `access-control-allow-origin: *`, `cache-control: no-store`, JSON equals `apiCatalog('links.example.com')`; same with a trailing slash; HEAD → 200 with the same content type; `/.well-known/ai-catalog.json`, `/.well-known/security.txt`, `/.well-known/api-catalog/x`, `/.well-known`, `/.well-known/` → 404 HTML; with `{ CLOUDFLARE_WORKER_ADMIN_HOSTNAME: '' }` and with `'links.example.com/x'` the api-catalog → 404; POST `/abc` → 405 with `allow: GET, HEAD`; no test above writes a data point. Update `index.test.ts`'s smoke test to `GET /abc` → 501 (other paths stay 501 until Task 5).
- [ ] **Step 4: Run** `npm test -w packages/redirect -w packages/core`: FAIL.
- [ ] **Step 5: Implement** `discovery.ts` (export from core `index.ts`), `responses.ts`, `helpers.ts`, and `index.ts`'s `fetch(request, env, ctx)`: methods other than GET/HEAD → `methodNotAllowed()`; when `pathname === '/.well-known'` or starts with `/.well-known/`, answer the api-catalog only for `parsePath` kind `well-known` with name `api-catalog` and `isHostname(env.CLOUDFLARE_WORKER_ADMIN_HOSTNAME)`, else `notFound()`; anything else stays `501 Not Implemented`.
- [ ] **Step 6: Run** `npm run typecheck && npm test`: PASS, coverage 100 in both packages.
- [ ] **Step 7: Commit** `feat(redirect): serve the api-catalog document`, `related #2`.

### Task 4: KV read-through lookups with not-found caching

**Files:**
- Create: `packages/redirect/src/store.ts`, `packages/redirect/test/store.test.ts`
- Modify: `packages/redirect/test/helpers.ts`

**Interfaces:**
- Consumes: `kvLinkKey`, `kvDomainKey`, `parseLinkRecord`, `parseDomainRecord`, `findLinkRow`, `findDomainRow`, `linkRecordFromRow`, `domainRecordFromRow`, `LINK_KV_TTL_SECONDS`.
- Produces:
  - `NOT_FOUND_CACHE_SECONDS = 120`
  - `class LookupError extends Error` (thrown when D1 fails)
  - `getLink(env: Env, ctx: ExecutionContext, hostname: string, slug: string): Promise<LinkRecord | null>` (`hostname` already normalized)
  - `getDomain(env: Env, ctx: ExecutionContext, hostname: string): Promise<DomainRecord | null>`
  - helpers: `seedDomain(opts: { hostname: string; rootDestination?: string; fallbackUrl?: string }): Promise<string>` (inserts an `account` row with `INSERT OR IGNORE`, returns the domain id; `fallbackUrl` set means `fallback_kind = 'redirect'`), `seedLink(opts: { hostname: string; slug: string; destination: string; status?: number; title?: string; utm?: Partial<Record<UtmKey, string>>; startsAt?: string; expiresAt?: string; expiredDestination?: string; og?: LinkOg; ogPassthrough?: boolean; createdAt?: string }): Promise<string>` (needs the domain seeded; returns the link id).

- [ ] **Step 1: Write the failing tests** (`getLink`/`getDomain` called directly with `testEnv()` and `createExecutionContext()`, always awaiting `waitOnExecutionContext(ctx)` before asserting KV or counts; a fresh host per test):
  - KV hit: a valid record `put` straight into KV with no D1 row is returned; `queries.link` is 0.
  - KV miss with a D1 row: returns `linkRecordFromRow(row)`; KV now holds `JSON.stringify` of it; `env.LINKS.list({ prefix: key })` reports an `expiration` within 60 seconds of `now + 1209600`.
  - case: seeding only `Ab`, `getLink(host, 'ab')` is `null`.
  - unknown slug: `null`; a second call is `null` and `queries.link` stays 1.
  - KV holds `'{"v":1'` with a valid D1 row: the record is returned and KV now parses.
  - KV holds a `v: 2` record: same as above.
  - **unservable row is not written and not re-queried:** D1 destination `ftp://example.com/` → `null`, `env.LINKS.get(key)` is `null`, a second call is `null` with `queries.link === 1`.
  - a `LINKS` override whose `get` throws falls through to D1; one whose `put` rejects still returns the record without throwing.
  - a `DB` override whose `prepare` throws makes `getLink` and `getDomain` reject with `LookupError`.
  - `getDomain`: KV miss reads D1 and writes `domain:<host>` with the 14-day TTL; an unknown host is `null` and a second call leaves `queries.domain` at 1; a row with `fallback_url = 'ftp://x.test/'` is `null` and is not written to KV.
- [ ] **Step 2: Run** `npm test -w packages/redirect`: FAIL.
- [ ] **Step 3: Implement** `getLink`: (1) `env.LINKS.get(key)` in a try/catch, parse with a safe `JSON.parse` and `parseLinkRecord`, return when valid; (2) `caches.default.match(notFoundKey)` → `null` on a hit; (3) `findLinkRow` wrapped so any throw becomes `LookupError`; (4) a valid record → `ctx.waitUntil(env.LINKS.put(key, JSON.stringify(record), { expirationTtl: LINK_KV_TTL_SECONDS }).catch(...))` and return it; (5) a row with no valid record → `console.error('slingshot: unservable link row', { linkId: row.id })`; (6) `ctx.waitUntil(caches.default.put(notFoundKey, new Response('', { headers: { 'cache-control': 'max-age=120' } })).catch(...))` and return `null`. Not-found keys per Decision 8. `getDomain` is the same shape with the domain functions.
- [ ] **Step 4: Run** `npm run typecheck -w packages/redirect && npm test -w packages/redirect`: PASS, coverage 100.
- [ ] **Step 5: Commit** `feat(redirect): add KV read-through link lookups`, `related #2`.

### Task 5: Redirects, scheduling, expiry and fallbacks

**Files:**
- Create: `packages/redirect/src/resolve.ts`, `packages/redirect/test/resolve.test.ts`, `packages/redirect/test/redirect.test.ts`
- Modify: `packages/redirect/src/index.ts`, `packages/redirect/src/responses.ts`, `packages/redirect/test/index.test.ts`

**Interfaces:**
- Consumes: `getLink`, `getDomain`, `LookupError` (Task 4); `parsePath`, `normalizeHostname`.
- Produces:
  - `type Resolution = { kind: 'active' } | { kind: 'expired'; url: string } | { kind: 'unavailable' }`
  - `resolveLink(record: LinkRecord, now: number): Resolution`
  - `mergeQuery(destination: string, utm: LinkRecord['utm'], requestSearch: string): string`
  - `responses.ts`: `redirect(location: string, status: RedirectStatus): Response` (empty body, `location`, `cache-control: no-store`), `serviceUnavailable(): Response` (503, `retry-after: 30`, `cache-control: no-store`, text `Service Unavailable`)
  - `index.ts` dispatch order used by Tasks 6–8: method check → `/.well-known/*` → `host = normalizeHostname(url.hostname)` → `parsePath` → `root` | `link` | `preview`/`qr` (still 501 until Task 8) | `invalid`; a `LookupError` anywhere → `serviceUnavailable()`.

- [ ] **Step 1: Write the failing tests** in `resolve.test.ts`:
  - `resolveLink`: no dates → active; `now` 1 ms before `startsAt` → unavailable; `now === Date.parse(startsAt)` → active; `now === Date.parse(expiresAt)` with `expiredDestination` → `{ kind: 'expired', url: expiredDestination }`; same without → unavailable.
  - `mergeQuery`, input → expected:
    1. `('https://example.com/a?q=a%20b', undefined, '')` → `'https://example.com/a?q=a%20b'` (unchanged)
    1. `('https://example.com/a?q=a%20b', { source: 'linkedin', medium: 'social' }, '')` → `'https://example.com/a?q=a%20b&utm_source=linkedin&utm_medium=social'`
    1. `('https://example.com/a#top', { source: 'x' }, '')` → `'https://example.com/a?utm_source=x#top'`
    1. `('https://example.com/', { source: 'linkedin' }, '?ref=nl')` → `'https://example.com/?utm_source=linkedin&ref=nl'`
    1. `('https://example.com/', { source: 'linkedin' }, '?utm_source=mail')` → `'https://example.com/?utm_source=mail'`
    1. `('https://example.com/?utm_source=orig', { source: 'linkedin' }, '')` → `'https://example.com/?utm_source=linkedin'`
    1. `('https://example.com/', undefined, '?a=1&a=2')` → `'https://example.com/?a=1&a=2'`
    1. `('https://example.com/', undefined, '?q=a%20b')` → `'https://example.com/?q=a+b'`
- [ ] **Step 2: Write the failing tests** in `redirect.test.ts` (via `call`, `seedDomain`, `seedLink`):
  - `/` → 302 to the exact `rootDestination`; no root and a redirect fallback → 302 to the fallback URL; no root and not-found → 404 HTML; an unknown host → 404.
  - `/7YpFM7` → 302, `location` equals the destination plus the link's UTMs, `cache-control: no-store`; seeded status 301, 307 and 308 are each returned; `/7YpFM7/` behaves the same; `?ref=nl` is merged.
  - **case variant falls back:** with only `7YpFM7` seeded, `/7ypfm7` on a not-found domain → 404.
  - **upper-case host with trailing dot redirects:** `https://${host.toUpperCase()}./7YpFM7` → 302.
  - `startsAt` one hour ahead → fallback; `expiresAt` one hour ago with `expiredDestination` and request `?a=1` → 302 to exactly `expiredDestination`; without → fallback.
  - unknown slug on a redirect-fallback domain → 302 to the fallback URL with no request query; on a not-found domain → 404; `/a/b` and `/a%2Bb` → fallback.
  - after a 404 for an unknown slug, `put`ting a valid record into KV makes the next request 302 (KV is read before the not-found cache).
  - a throwing `DB` override → 503 with `retry-after: 30`.
- [ ] **Step 3: Run** `npm test -w packages/redirect`: FAIL.
- [ ] **Step 4: Implement** `resolve.ts` and the `root`, `link` and `invalid` branches. `mergeQuery`: build the additions (UTM pairs, then each distinct request key replacing earlier values); none → return `destination`; else parse with `URL`; if no addition key is in the destination's own `searchParams`, set `url.search` to the existing raw search plus `&` (or `?`) plus `new URLSearchParams(additions).toString()` and return `url.href`; otherwise delete and re-append the colliding keys through `searchParams`. Not-found flow: `getDomain` → fallback redirect (302) or `notFound()`; unknown domain → `notFound()`. Change the smoke test in `index.test.ts` to `GET /abc+` → 501, so the remaining 501 branch stays covered until Task 8.
- [ ] **Step 5: Run** `npm run typecheck && npm test`: PASS, coverage 100.
- [ ] **Step 6: Commit** `feat(redirect): redirect links with expiry and UTMs`, `related #2`.

### Task 6: Click and not-found events

**Files:**
- Create: `packages/core/src/events.ts`, `packages/core/test/events.test.ts`, `packages/redirect/src/ua.ts`, `packages/redirect/test/ua.test.ts`, `packages/redirect/src/events.ts`, `packages/redirect/test/events.test.ts`
- Modify: `packages/core/src/index.ts`, `packages/redirect/src/index.ts`

**Interfaces:**
- Produces (core `events.ts`):
  - `type ClickOutcome = 'redirect' | 'expired' | 'passthrough' | 'not-found'`, `type BotClass = 'human' | 'preview' | 'search' | 'other'`, `type DeviceClass = 'desktop' | 'mobile' | 'tablet' | 'bot' | 'unknown'`
  - `interface ClickEvent { hostname: string; path: string; linkId: string | null; outcome: ClickOutcome; country: string; referrerHost: string; browser: string; os: string; device: DeviceClass; bot: BotClass }`
  - `EVENT_BLOBS = ['hostname', 'path', 'linkId', 'outcome', 'country', 'referrerHost', 'browser', 'os', 'device', 'bot'] as const`
  - `toDataPoint(event: ClickEvent): AnalyticsEngineDataPoint`: blobs in `EVENT_BLOBS` order (`linkId` null → `''`, `path` sliced to 256), `doubles: [1]`, `indexes: [hostname.slice(0, 96)]`.
- Produces (redirect):
  - `ua.ts`: `interface UaInfo { browser: string; os: string; device: DeviceClass; bot: BotClass }`, `classifyUserAgent(ua: string | null): UaInfo`, and the lists from Decision 13 as `SEARCH_CRAWLERS`, `PREVIEW_BOTS`, `OTHER_BOTS`.
  - `events.ts`: `referrerHost(referer: string | null): string` (lowercased hostname, `''` when absent or unparseable), `clickEvent(input: { request: Request; hostname: string; path: string; linkId: string | null; outcome: ClickOutcome; ua: UaInfo }): ClickEvent` (`country` from `request.cf?.country`, else `''`), `recordEvent(env: Env, event: ClickEvent): void` (calls `env.EVENTS.writeDataPoint(toDataPoint(event))` in a try/catch that logs `slingshot: event write failed`).

- [ ] **Step 1: Write the failing tests.**
  - core `events.test.ts`: a full event maps to blobs in `EVENT_BLOBS` order with `doubles: [1]` and `indexes: [hostname]`; `linkId: null` → blob 3 is `''`; a 300-character path is cut to 256; a 120-character hostname index is cut to 96.
  - `ua.test.ts` (table, `bot` / `device` / `browser` / `os`): `Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)` → preview; `Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)` → preview; `Mozilla/5.0 (Windows NT 6.1; WOW64) SkypeUriPreview Preview/0.5 skype-url-preview@microsoft.com` → preview; `LinkedInBot/1.0 (compatible; Mozilla/5.0; Apache-HttpClient +http://www.linkedin.com)` → preview; `Twitterbot/1.0` → preview; `facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)` → preview; `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_11_1) AppleWebKit/601.2.4 (KHTML, like Gecko) Version/9.0.1 Safari/601.2.4 facebookexternalhit/1.1 Facebot Twitterbot/1.0` → preview; `TelegramBot (like TwitterBot)` → preview; `WhatsApp/2.23.20.0` → preview; `Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)` → search; `Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)` → search; `... Safari/605.1.15 (Applebot/0.1; +http://www.apple.com/go/applebot)` → search; `curl/8.4.0` → other; `null` and `''` → other with device `unknown`; every non-human row has device `bot`, browser `Other`, os `Other`. Humans: Chrome on Windows (`Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36`) → Chrome, Windows, desktop; the same with `Edg/131.0.0.0` → Edge; `Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1` → Safari, iOS, mobile; `Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1` → Safari, iOS, tablet; `Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0` → Firefox, Android, mobile; `Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36` → Chrome, Android, tablet; Safari on macOS → Safari, macOS, desktop; Firefox on `X11; Linux x86_64` → Firefox, Linux, desktop; `CrOS` → ChromeOS; Opera (`OPR/`) → Opera; Samsung (`SamsungBrowser/`) → Samsung Internet; an unknown string → Other, Other, `unknown`, human.
  - `events.test.ts` (via `call`, Chrome-on-Windows UA, `referer: https://News.Example.com/a/b?c=d`, `cf-connecting-ip: 203.0.113.7`, `x-forwarded-for: 203.0.113.7`): a click writes exactly one point whose blobs are `[host, '7YpFM7', linkId, 'redirect', '', 'news.example.com', 'Chrome', 'Windows', 'desktop', 'human']`; `JSON.stringify(points)` contains none of `203.0.113.7`, `Mozilla/5.0`, `/a/b?c=d`; an unknown slug writes one point with outcome `not-found` and linkId `''`; `/a/b?x=1` records path `a/b`; an expired link with a destination records `expired`; `/`, `/.well-known/api-catalog`, a 405 and a 503 write no point; `clickEvent` with `new Request(url, { cf: { country: 'NL' } } as RequestInit)` gives country `NL`; a throwing `writeDataPoint` still returns the redirect.
- [ ] **Step 2: Run** `npm test -w packages/core -w packages/redirect`: FAIL.
- [ ] **Step 3: Implement.** Browser order: Edge (`edg/`), Opera (`opr/`), Samsung Internet, Chrome (`chrome/`, `crios/`), Firefox (`firefox/`, `fxios/`), Safari (`safari/`), else Other. OS order: iOS (`iphone`, `ipad`, `ipod`), Android, ChromeOS (`cros`), Windows, macOS (`macintosh`), Linux, else Other. Device: `ipad` or Android without `mobile` → tablet; `mobi`/`iphone` → mobile; Windows, macOS, Linux, ChromeOS → desktop; else `unknown`. In `index.ts`, classify the UA once per link or invalid request, build the response, call `recordEvent`, then return.
- [ ] **Step 4: Run** `npm run typecheck && npm test`: PASS, coverage 100.
- [ ] **Step 5: Commit** `feat(redirect): record click and not-found events`, `related #2`.

### Task 7: OpenGraph passthrough

**Files:**
- Create: `packages/redirect/src/html.ts`, `packages/redirect/test/html.test.ts`, `packages/redirect/test/passthrough.test.ts`
- Modify: `packages/redirect/src/index.ts`

**Interfaces:**
- Consumes: `classifyUserAgent`, `mergeQuery`, `resolveLink`.
- Produces: `escapeHtml(value: string): string` (escapes `&`, `<`, `>`, `"`, `'`), `httpUrlOrNull(value: string | undefined): string | null`, `passthroughPage(url: string, og: LinkOg): Response` (200, `content-type: text/html; charset=utf-8`, `cache-control: no-store`, `x-robots-tag: noindex`).

- [ ] **Step 1: Write the failing tests.** `html.test.ts`: `escapeHtml(`a&<>"'`)` → `a&amp;&lt;&gt;&quot;&#39;`; `httpUrlOrNull('javascript:alert(1)')` → `null`. `passthrough.test.ts` (link with `ogPassthrough: true`, `og: { title: 'T & <b>', description: 'D', image: 'https://example.com/i.png', siteName: 'S' }`, utm source `x`):
  - Slackbot UA → 200 HTML containing `<meta property="og:title" content="T &amp; &lt;b&gt;">`, `<link rel="canonical" href="{url}">`, `<meta http-equiv="refresh" content="0; url={url}">`, `og:url`, `og:description`, `og:image`, `og:site_name`, `<meta name="twitter:card" content="summary_large_image">`, `twitter:title`, where `{url}` is the destination with `utm_source=x` (HTML-escaped); one point with outcome `passthrough` and bot `preview`.
  - without an image → `twitter:card` is `summary` and no `og:image`; image `javascript:alert(1)` → no `og:image`.
  - Googlebot, Chrome, and Slackbot on a link with passthrough off → 302; passthrough on with no `og.title` → 302; an expired link with a destination and passthrough on → 302 to the expired destination.
- [ ] **Step 2: Run** `npm test -w packages/redirect`: FAIL.
- [ ] **Step 3: Implement** `passthroughPage` as `<!doctype html>`, `<html lang="en">`, a `<head>` holding `<meta charset="utf-8">`, `<title>`, the canonical link, the refresh, `og:type` `website`, `og:url`, `og:title`, then `og:description`, `og:image`, `og:site_name`, `twitter:card`, `twitter:title`, `twitter:description`, `twitter:image` only when set, and a `<body>` with one `<a href>` to the URL. Wire the check from Decision 14 into the active-link branch.
- [ ] **Step 4: Run** `npm run typecheck && npm test`: PASS, coverage 100.
- [ ] **Step 5: Commit** `feat(redirect): serve OpenGraph passthrough pages`, `related #2`.

### Task 8: Preview page and QR code

**Files:**
- Create: `packages/redirect/src/preview.ts`, `packages/redirect/src/qr.ts`, `packages/redirect/test/preview.test.ts`
- Modify: `packages/redirect/src/index.ts`, `packages/redirect/package.json` (`"uqr": "^0.1.3"` in `dependencies`), `package-lock.json`

**Interfaces:**
- Consumes: `escapeHtml`, `httpUrlOrNull`, `json`, `notFound`, `resolveLink`, `mergeQuery`, `getLink`.
- Produces:
  - `interface PreviewData { shortUrl: string; destination: string; title: string | null; description: string | null; image: string | null; createdAt: string | null; qrUrl: string }`
  - `wantsJson(accept: string | null): boolean`
  - `previewData(hostname: string, slug: string, record: LinkRecord, resolution: Exclude<Resolution, { kind: 'unavailable' }>): PreviewData` (`shortUrl` `https://<hostname>/<slug>`, `qrUrl` `shortUrl + '+qr'`; active: destination `mergeQuery(record.destination, record.utm, '')`, description and image from `og`; expired: destination `resolution.url`, description and image `null`)
  - `previewResponse(data: PreviewData, accept: string | null): Response` (JSON via `json()` or HTML; both with `vary: Accept` and `x-robots-tag: noindex`; HTML with `content-security-policy: default-src 'none'; img-src 'self' https: data:; style-src 'unsafe-inline'`)
  - `qrSvg(text: string): string` = `renderSVG(text, { ecc: 'M', border: 2 })`; `qrResponse(shortUrl: string): Response` (200, `content-type: image/svg+xml`, `cache-control: public, max-age=86400`)

- [ ] **Step 1: Write the failing tests** (link `7YpFM7` with title `Title`, `og.description` `D`, `og.image` `https://example.com/i.png`, `createdAt` `2026-01-02T03:04:05.000Z`):
  - `wantsJson`: `'application/json'` true; `'text/html,application/xhtml+xml,*/*;q=0.8'` false; `'*/*'` false; `null` false; `'application/json, text/html'` false.
  - `/7YpFM7+` with `accept: application/json` → 200 JSON equal to `{ shortUrl: 'https://<host>/7YpFM7', destination, title: 'Title', description: 'D', image: 'https://example.com/i.png', createdAt: '2026-01-02T03:04:05.000Z', qrUrl: 'https://<host>/7YpFM7+qr' }`, `vary: Accept`.
  - the HTML preview contains the destination as a link, the title, description, `<img src="https://example.com/i.png"`, the creation date, `<img src="/7YpFM7+qr"`, and one `<script type="application/ld+json">` whose parsed content equals `{ '@context': 'https://schema.org', '@type': 'WebPage', url: shortUrl, name: 'Title', description: 'D', dateCreated: createdAt, image, significantLink: destination }`; `x-robots-tag: noindex`.
  - **JSON-LD breakout:** with title `</script><script>alert(1)</script>` the page contains `</script>` exactly once and the JSON-LD text contains `</script>`.
  - unknown slug `+`, a scheduled link, and an expired link without a destination → 404 with no point; an expired link with a destination → destination is that URL and description is `null`.
  - `/7YpFM7+qr` → 200, `image/svg+xml`, `cache-control: public, max-age=86400`, body equal to `renderSVG('https://<host>/7YpFM7', { ecc: 'M', border: 2 })`; unknown → 404; neither preview nor QR writes a point.
- [ ] **Step 2: Run** `npm install` then `npm test -w packages/redirect`: FAIL.
- [ ] **Step 3: Implement** `preview.ts` and `qr.ts`, replace the `preview`/`qr` 501 branch, and delete `packages/redirect/test/index.test.ts` (no 501 path is left). JSON-LD omits `null` fields and is serialized with `JSON.stringify(...).replaceAll('<', '\\u003c')`. All HTML text and attributes go through `escapeHtml`.
- [ ] **Step 4: Run** `npm run typecheck && npm test`: PASS, coverage 100.
- [ ] **Step 5: Commit** `feat(redirect): add preview pages and QR codes`, `related #2`.

### Task 9: Deploy workflow and instance ids

**Files:**
- Create: `scripts/fill-instance-ids.mts`, `scripts/fill-instance-ids.test.mts`, `.github/workflows/deploy-slingshot-redirect.yml`
- Modify: `.github/settings-names.json`, `.github/workflows/actions.lock`, `docs/build-code-release.md` (§4), `scripts/no-committed-ids.mts` (its header comment says a bootstrap script fills ids on the owner's machine; change it to say CI fills them at deploy time with `scripts/fill-instance-ids.mts`)

**Interfaces:**
- Produces: `fillInstanceIds(toml: string, ids: { d1DatabaseId: string; kvLinksId: string }): string` and a CLI `node scripts/fill-instance-ids.mts <wrangler.toml>` that reads `CLOUDFLARE_D1_DATABASE_ID` and `CLOUDFLARE_KV_LINKS_NAMESPACE_ID` from the environment, rewrites the file in place, and exits 1 with a message on any error. Issue #4 reuses it for the admin Worker.

- [ ] **Step 1: Write the failing tests** (`node --test`): with `d1DatabaseId` `2f6c0b1e-1234-4abc-8def-0123456789ab` and `kvLinksId` `0123456789abcdef0123456789abcdef`, the text of `packages/redirect/wrangler.toml` and of `packages/admin/wrangler.toml` each come back with `database_id = "2f6c…"` and `id = "0123…"` and no `PLACEHOLDER_SET_BY_BOOTSTRAP`; a D1 id that is not a lowercase UUID throws an error naming `CLOUDFLARE_D1_DATABASE_ID`; a KV id that is not 32 lowercase hex throws naming `CLOUDFLARE_KV_LINKS_NAMESPACE_ID`; text with zero or two `database_id = "PLACEHOLDER_SET_BY_BOOTSTRAP"` lines throws; text with a leftover `preview_id = "PLACEHOLDER_SET_BY_BOOTSTRAP"` throws; running the CLI with `spawnSync(process.execPath, [script, tmpFile], { env: {} })` exits 1.
- [ ] **Step 2: Run** `node --test scripts/fill-instance-ids.test.mts`: FAIL.
- [ ] **Step 3: Implement** with line regexes `^database_id = "PLACEHOLDER_SET_BY_BOOTSTRAP"$` and `^id = "PLACEHOLDER_SET_BY_BOOTSTRAP"$` (multiline, each exactly once), id regexes `^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$` and `^[0-9a-f]{32}$`, then a final check that no placeholder remains.
- [ ] **Step 4: Register settings** in `.github/settings-names.json`: `CI_DEPLOY_ENABLED` (var, `optional: true`), `CLOUDFLARE_ACCOUNT_ID` (var), `CLOUDFLARE_API_TOKEN` (secret, `source`: "Cloudflare dashboard > My Profile > API Tokens: a token from the Edit Cloudflare Workers template, scoped to the instance account; the admin deploy also needs D1 Edit"), `CLOUDFLARE_D1_DATABASE_ID` (var), `CLOUDFLARE_KV_LINKS_NAMESPACE_ID` (var), `CLOUDFLARE_WORKER_ADMIN_HOSTNAME` (var).
- [ ] **Step 5: Write `deploy-slingshot-redirect.yml`** exactly:

  ```yaml
  name: Deploy slingshot-redirect

  # Deploys the redirect Worker through the release gate (ADR 0003).
  # Tests are not re-run: they gate PRs, not deploys (ADR 0006). D1
  # migrations are applied only by the admin deploy; this workflow
  # never touches the schema.

  defaults:
    run:
      shell: bash

  on:
    push:
      branches: [main]
      # the release commit changes only package.json and
      # package-lock.json, so both must trigger or a release never
      # deploys
      paths:
        - 'packages/redirect/**'
        - 'packages/core/**'
        - 'package.json'
        - 'package-lock.json'
        - '.github/workflows/deploy-slingshot-redirect.yml'
        - '!**/*.md'
    workflow_dispatch:
      inputs:
        force:
          description: Deploy even when a version bump is pending (bypasses the release gate).
          type: boolean
          default: false

  permissions:
    contents: read

  concurrency:
    group: ${{ github.workflow }}
    cancel-in-progress: false

  env:
    NODE_VERSION: 22.x

  jobs:
    deploy:
      name: Deploy slingshot-redirect
      # unset on forks and before the instance is bootstrapped, so the
      # job skips instead of failing
      if: vars.CI_DEPLOY_ENABLED == 'true'
      runs-on: ubuntu-latest
      timeout-minutes: 15
      steps:
        - name: Checkout repo codebase
          uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
          with:
            fetch-depth: 0
            # the gate reads old blobs on demand, which needs the token
            filter: blob:none # zizmor: ignore[artipacked]

        # no npm cache: a deploy must not restore a cache a PR run wrote
        - name: 🔧  Setup Node v${{ env.NODE_VERSION }}
          uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0
          with:
            node-version: ${{ env.NODE_VERSION }}

        - name: 🔖  Check pending release
          id: gate
          uses: ./.github/actions/check-pending-release
          with:
            unit: .
            before: ${{ github.event.before }}
            force: ${{ github.event_name == 'workflow_dispatch' && inputs.force && 'true' || 'false' }}

        - name: ⬇️  Install workspace dependencies
          if: steps.gate.outputs.deploy == 'true'
          run: npm ci

        - name: 🧩  Fill instance ids into wrangler.toml
          if: steps.gate.outputs.deploy == 'true'
          env:
            CLOUDFLARE_D1_DATABASE_ID: ${{ vars.CLOUDFLARE_D1_DATABASE_ID }}
            CLOUDFLARE_KV_LINKS_NAMESPACE_ID: ${{ vars.CLOUDFLARE_KV_LINKS_NAMESPACE_ID }}
          run: node scripts/fill-instance-ids.mts packages/redirect/wrangler.toml

        - name: 🚀  Deploy the Worker
          if: steps.gate.outputs.deploy == 'true'
          working-directory: packages/redirect
          env:
            CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
            CLOUDFLARE_ACCOUNT_ID: ${{ vars.CLOUDFLARE_ACCOUNT_ID }}
            CLOUDFLARE_WORKER_ADMIN_HOSTNAME: ${{ vars.CLOUDFLARE_WORKER_ADMIN_HOSTNAME }}
          run: npx wrangler deploy --var "CLOUDFLARE_WORKER_ADMIN_HOSTNAME:$CLOUDFLARE_WORKER_ADMIN_HOSTNAME"
  ```

  If zizmor reports a medium-or-higher finding, fix it the way the finding says; suppress only with an inline `# zizmor: ignore[<audit>]` and a reason comment, and report any suppression in the task summary.
- [ ] **Step 6: Docs §4** of `docs/build-code-release.md`: change the intro to say the redirect deploy exists and admin and CLI arrive with issues #4 and #5; set the `redirect` row's status to `active` and the others to `arrives with issue #4` / `#5`; add a paragraph that the redirect deploy never applies D1 migrations (the admin deploy owns them), that it skips unless `CI_DEPLOY_ENABLED` is `true`, and that hostnames are attached as Custom Domains by the CLI, not by the deploy; add a table of the settings from Step 4 (name, kind, what it is). Use `gh workflow run deploy-slingshot-redirect.yml -f force=true` as the force example in §6.
- [ ] **Step 7: Verify**: `npm run actions:lock`, then `npm run actions:lock:verify`, `npm run lint:workflows`, `npm run lint:workflows:security`, `npm run typecheck:scripts`, `npm run test:scripts` (includes the settings-names, lock-local-deps, pin and no-committed-ids guards), and the local-action path check from `CLAUDE.md` prints only `OK`.
- [ ] **Step 8: Commit** `ci: add the redirect Worker deploy workflow`, `related #2`.

### Task 10: Docs, ADR check and whole-issue verification

**Files:**
- Modify: `packages/redirect/README.md`, `README.md`, `.claude/rules/WORKERS.md`, `CLAUDE.md`, and `docs/adrs/` only as Step 2 confirms

- [ ] **Step 1: Docs.** `packages/redirect/README.md`: what the Worker serves, as a table of paths (`/`, `/{slug}`, `/{slug}+`, `/{slug}+qr`, `/.well-known/api-catalog`, other `/.well-known/*`) and their responses; the lookup order and TTLs; the event fields and what is never stored; the bot lists' location (`src/ua.ts`); the `CLOUDFLARE_WORKER_ADMIN_HOSTNAME` var; `npm run types` after any binding change. `.claude/rules/WORKERS.md`: invocation logs are off on both Workers (admin: OAuth codes in URLs; redirect: client IP and user agent in headers); `worker-configuration.d.ts` is regenerated with `npm run types -w packages/<p>` and checked by `types:check` inside `typecheck`; the Workers bind no routes (Custom Domains are attached by the CLI). `CLAUDE.md`: mention the redirect deploy workflow under CI/CD and `types:check` under commands. `README.md`: status line notes the redirect Worker exists; no deploy guide yet.
- [ ] **Step 2: ADR check** (`.claude/rules/ADR.md`): candidates are (a) the KV record compatibility rule (Decisions 2–3), (b) shortlink hostnames attached as Custom Domains outside Wrangler config, with no routes in the deploy (Decision 17), (c) no invocation logs on either Worker for privacy (Decision 16). Ask Andrew which warrant an ADR; write only the confirmed ones as `0010-…` onward from the template, update `docs/adrs/README.md`, and link the PR (not this plan) per ADR 0004.
- [ ] **Step 3: Full verification** in a throwaway clone of the branch under the session scratchpad: `npm ci && npm run typecheck && npm test && npm run typecheck:scripts && npm run test:scripts && npm run lint:workflows && npm run lint:workflows:security && npm run actions:lock:verify`. All pass; every package reports 100 coverage; `git status` in the worktree is clean apart from the commit below.
- [ ] **Step 4: Spec check**: walk issue #2's acceptance criteria and name the test that covers each in the task summary (lookup and 14-day KV write: Task 4; Cache API not-found and fallback: Tasks 4–5; scheduling and expiry: Task 5; status and query merge: Task 5; events and privacy: Task 6; preview and QR: Task 8; passthrough never for crawlers: Task 7; api-catalog and other `/.well-known/*`: Task 3).
- [ ] **Step 5: Commit** `docs: document the redirect Worker`, footer `closes #2` (plus any ADR files from Step 2 in the same commit).
