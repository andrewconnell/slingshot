# Agent Discovery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An agent that knows only the admin host or only a shortlink domain finds the REST API and the MCP server: both Workers serve an AI Catalog (ARD) manifest at `/.well-known/ai-catalog.json`, `slingshot domain attach` writes the `_index`, `_mcp` and `_catalog` `_agents` records only after the documents they name answer 200, and `slingshot verify --discovery` checks the records over DNS-over-HTTPS, DNSSEC validation, and every URL they name.

**Architecture:** `core`'s `./discovery` module builds the one catalog document (`aiCatalog(adminHostname)`) and the record set (`agentRecords(hostname, adminHostname)`), so the admin Worker, the redirect Worker and the CLI agree byte for byte, as they already do for `apiCatalog`. Both Workers answer the catalog at two paths with `Access-Control-Allow-Origin: *`. The CLI fills the `ATTACH_FOLLOW_UPS` seam in `domain-attach.ts` with one follow-up that lists the `_agents` names, refuses on any foreign record, probes the documents (retrying while a new Custom Domain comes up), then creates the missing records with the operator's token. `verify --discovery` resolves the records through Cloudflare's DoH JSON API with `do=1`, requires `AD: true`, and GETs every URL.

**Tech Stack:** As #7, no new dependency: Hono and `hono/cors` in the admin Worker, `@cloudflare/vitest-plugin` 1.11.3 (istanbul) for `core`, `redirect` and `admin`, Vitest 5.1.2 (v8) for the CLI, TypeScript strict. Specs verified 2026-12-14: AI Catalog v0.9 release candidate (`ai-catalog.io/spec`: `specVersion` `"0.9"`, required `specVersion` and `entries`, `host.displayName`, entry `identifier`, `type`, exactly one of `url`/`data`, served at `/.well-known/ai-catalog.json`, nested catalogs `application/ai-catalog+json`); ARD v0.91 "Proposal" (2026-08-26, `ards-project/ard-spec`: primary path `/.well-known/ard.json`, `ai-catalog.json` the predecessor, entries need `identifier` `urn:air:<publisher>:<name>[:<kind>]`, `displayName`, `type`, one of `url`/`data`, `representativeQueries` 2 to 5 as a SHOULD) and `draft-bu-dawn-ard-discovery-00` (2026-10-30); Chrome Lighthouse's ARD audit (checks `ard.json`, falls back to `ai-catalog.json` with a warning); DNS-AID `draft-mozleywilliams-dawn-dnsaid-00` (2026-11-02, expires 2027-05-06; replaces `draft-mozleywilliams-dnsop-dnsaid-02`): `_index._agents.<domain>` SVCB is the organization index, its new SvcParamKeys (`proto`, `path`, `well-known`, `desc-ref`) still have no IANA numbers, records SHOULD be DNSSEC-signed, TXT is the fallback; RFC 9460. Cloudflare docs the same day: DNS record create takes `data: { priority, target, value }` for SVCB; TXT content without quotes is auto-quoted; `GET /zones/{id}/dnssec` returns `status` `active`, `pending`, `pending-disabled` or `disabled`; the 1.1.1.1 DoH JSON API (`https://cloudflare-dns.com/dns-query`, `accept: application/dns-json`) is rolling out presentation format for SVCB `data` (`1 target.example.com. alpn=h2`) and until then may answer RFC 3597 generic hex (`\# <len> <hex>`).

**Spec:** `docs/superpowers/specs/issue-1066-20261212-slingshot-shortlinks-design.md`, sections "Admin Worker → Discovery documents", "Admin Worker → Agent discovery" (the record table, DNSSEC, who writes the records, order, the CLI's discovery check), "Redirect Worker" step 1, "Domains", "Calls I made" (DNS-AID points `_index` and `_mcp` at the admin host). Issue: #8. Branch `issue-008-agent-discovery` from `main` (d7c6ee1, release 1.3.0).

**Builds on (read the code, not this summary):** `packages/core/src/discovery.ts` (`ADMIN_PATHS`, `apiCatalog`, `isHostname`, `API_CATALOG_CONTENT_TYPE`) and `src/path.ts` (`parsePath` → `{ kind: 'well-known', name }`); `packages/admin/src/web/app.ts` (`registerDiscoveryRoutes`, `PUBLIC_CACHE`) and `src/config.ts` (`adminOrigin`); `packages/redirect/src/index.ts` (`wellKnown`, `route`) and `src/responses.ts` (`json`, `notFound`); `packages/cli/src/commands/domain-attach.ts` (`AttachContext`, `AttachFollowUp`, `ATTACH_FOLLOW_UPS`, `domainAttach`, `runFollowUps`), `src/cloudflare/client.ts` (`CloudflareClient`, `DnsRecord`, `NewDnsRecord`, `createDnsRecord` with the `RESTORE` policy, `CloudflareError`), `src/commands/verify.ts` (`verify`, `probeUrl`, `VERIFY_USER_AGENT`, `VERIFY_TIMEOUT_MS`), `src/http.ts` (`fetchJson`, `RateLimitedError`), `src/config.ts` (`parseOptions`, `readSetting`, `parseApiOrigin`, `parseHostnameArg`, `EXIT`, `UsageError`, `plural`), `src/slingshot/client.ts` (`SlingshotClient.apiUrl`); test helpers `packages/cli/test/helpers/{deps,fetch}.ts` (`testDeps` records sleeps, `fakeFetch` keyed by exact `<METHOD> <url>`, `jsonReply`), `packages/redirect/test/helpers.ts` (`call`, admin hostname `links.example.com`), `packages/admin/test/helpers/oauth.ts` (`ORIGIN` = `https://example.test`).

## Global Constraints

- Public repo, MIT. No Cloudflare account, zone, D1 or KV id, route, `zone_name` or instance hostname in any tracked file; Wrangler ids stay `PLACEHOLDER_SET_BY_BOOTSTRAP`. Never link into the private `andrewconnell.com` repo. Tests and docs use `aconn.me`, `links.example.com`, `example.test`, `www.example.com`.
- No task runs `wrangler deploy`, `wrangler versions …`, `wrangler secret …`, anything with `--remote`, `npm publish`, or changes GitHub, npm, DNS or Cloudflare settings. No task touches live DNS: every Cloudflare, DoH and HTTPS call in tests goes through `fakeFetch` (CLI; `test/setup.ts` blocks the global fetch) or never leaves the Workers pool.
- No new Worker binding, var, secret, Durable Object, D1 migration, GitHub variable or secret. `wrangler.toml`, `worker-configuration.d.ts`, `.github/settings-names.json` and the workflows do not change.
- TypeScript only, `strict: true`, erasable syntax only. Outside data (DoH JSON, Cloudflare answers, fetched catalogs) is `unknown` and narrowed with `isObj`. `any` only with a `// reason:` comment.
- Coverage stays 100 in every package: istanbul in the Workers pool (`/* istanbul ignore next -- @preserve */`), v8 in the CLI (`/* v8 ignore next -- @preserve */`), only on a genuinely unreachable guard, with a comment saying why.
- The catalog is a claim about capability: it lists only the MCP server card and the OpenAPI description, both of which exist today. Never add an entry for something that does not exist.
- CLI rules from #5: secrets only from the environment; errors and output never carry a token or a request header; every new message is a full sentence; `Deps` is the only way out (fetch, sleep, clock).
- ADRs: this issue owns `0023` and `0024` only (#9 owns `0025`–`0027`). Write them from `docs/adrs/0000-adr-template.md` with `status: Proposed`, an empty `approval_date:` and `| Approval | Pending |`, without asking.
- Shared files (another worktree edits some of them in parallel for #9): keep every edit additive and localized to the lines named in the task; append index rows at the end of their table.
- Markdown prose unwrapped (one line per paragraph); ordered lists `1.` on every item; a domain or URL in prose that is not a link is inline code.
- Commits: Conventional Commits, title at most 50 characters, no emoji, bullet body (lowercase first, wrapped at 72), footer `related #8` (`closes #8` only on Task 6's commit), then `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Commits are signed as usual (no `--no-gpg-sign`). Write the message to a temp file and run `git commit -F <file>`.
- Every task ends green on, as applicable: `npm run typecheck`, `npm test`, `npm run test:coverage -w packages/<p>` for each package touched, `npm run typecheck:scripts`, `npm run test:scripts`.

## Decisions this plan makes (check before executing)

1. **Scope.** In: the catalog on both Workers, the three `_agents` records per shortlink domain written by `domain attach`, the order rule, `verify --discovery`, and a DNSSEC check. Out: writing the admin host's own records (they live in the zone of the admin hostname, which its owner manages; the spec has them added through DNS-as-code outside this repo), enabling DNSSEC (a one-time dashboard toggle per zone), Zonekeeper (#15), nightly jobs and OpenTelemetry (#9).
1. **Catalog format: AI Catalog v0.9, ARD-compatible.** One document: `specVersion: "0.9"`, `host: { displayName: "Slingshot", identifier: <admin hostname>, documentationUrl }`, and two entries, each with `identifier`, `displayName`, `description`, `type`, `url` and three `representativeQueries`. Identifiers `urn:air:<admin hostname>:slingshot:mcp` and `urn:air:<admin hostname>:slingshot:api` satisfy all three URN forms in circulation (AI Catalog `urn:air:{publisher}:{name}[:{kind}]`, ARD v0.91, and the older `urn:air:<fqdn>:<namespace>:<name>` that andrewconnell.com's validator enforces). Types: `application/mcp-server-card+json` (AI Catalog and ARD's registered name) and `application/vnd.oai.openapi+json` (as `apiCatalog`). Why: the issue and spec name `ai-catalog.json`, and AI Catalog is the format that path belongs to; the ARD fields we add (`representativeQueries`) are optional extras there.
1. **Two paths, one body.** Both Workers serve the catalog at `/.well-known/ai-catalog.json` and `/.well-known/ard.json`. Why: ARD v0.91 consumers MUST fetch `ard.json` and Lighthouse checks it first, while the spec, the issue and the `_catalog` record name `ai-catalog.json`. A trailing slash is accepted (as `parsePath` does today); `/.well-known/ai-catalog.json/x` stays 404.
1. **Same document on every host.** The shortlink domains serve exactly `aiCatalog(CLOUDFLARE_WORKER_ADMIN_HOSTNAME)`, the admin host `aiCatalog(<its hostname>)`. The publisher of both entries is the admin host, so the identifiers and `host` must not change with the hostname that answers. A nested-catalog pointer (`application/ai-catalog+json`) was rejected: older checkers require `representativeQueries` on every entry and do not follow nesting.
1. **`Content-Type: application/json`** on both paths and both Workers (the redirect Worker's `json()` adds `; charset=utf-8`). `application/ai-catalog+json` and `application/ard+json` are SHOULDs in young drafts; plain JSON is what every checker in use parses, and what andrewconnell.com's runbook requires. Caching follows each Worker's existing discovery documents: admin `public, max-age=300` with CORS `GET, HEAD, OPTIONS`; redirect `no-store` with `access-control-allow-origin: *`. The redirect Worker answers 404 while `CLOUDFLARE_WORKER_ADMIN_HOSTNAME` is not a hostname, like `api-catalog`.
1. **Record set: exactly the spec's three.** `_index._agents.<h>` and `_mcp._agents.<h>` SVCB `1 <admin>. alpn="h2,h3" port=443`, `_catalog._agents.<h>` TXT `url=https://<h>/.well-known/ai-catalog.json`. Only registered RFC 9460 keys (`alpn`, `port`): DNS-AID-00's keys still have no IANA numbers. `_entries._agents` (ARD's current DNS binding) and `_a2a` are not published (no A2A agent exists; `_entries` is a follow-up in ADR 0024). The `_catalog` TXT is ARD's earlier binding that andrewconnell.com publishes and the spec's table requires; no current draft defines it.
1. **Cloudflare record shape.** SVCB body `{ type: 'SVCB', name, ttl: 3600, proxied: false, data: { priority: 1, target: '<admin>.', value: 'alpn="h2,h3" port=443' }, comment: 'Slingshot agent discovery' }`; TXT body `{ type: 'TXT', name, ttl: 3600, proxied: false, content: '"url=https://<h>/.well-known/ai-catalog.json"', comment: 'Slingshot agent discovery' }` (quoted, so Cloudflare stores what we sent). TTL 3600, the value andrewconnell.com settles on; records are written only after the documents answer 200, so the short publish TTL there buys nothing here. Rollback is deleting the records, effective within an hour.
1. **Idempotent, all-or-nothing preflight.** The follow-up lists each record name. A record equal to the desired one (TTL and comment ignored; SVCB compared after normalizing quotes, trailing dot, case and `alpn` order) counts as published. Any other record at one of the three names (a different SVCB, a CNAME, any other TXT) is a conflict: nothing is written, the conflicts are printed, exit 1, and the operator fixes them by hand. Re-running `domain attach <h>` on an attached host runs the follow-up again and creates only what is missing.
1. **Order rule, with waiting.** Before creating any record (not in a dry run, not when all are already published) the follow-up checks the documents the records name: `https://<h>/.well-known/ai-catalog.json`, `https://<admin>/.well-known/ai-catalog.json`, `https://<admin>/.well-known/mcp/server-card.json`, and every entry `url` in those catalogs. Each must answer 200 without a redirect, and each catalog must be JSON whose entry URLs are all on `https://<admin>/`. Up to 12 attempts 10 s apart (about 2 minutes, for a new Custom Domain's certificate); then exit 1 and nothing is written.
1. **DNSSEC: warn, never block.** The follow-up reads `GET /zones/{id}/dnssec` before any write; a status other than `active`, or a failed read, prints a warning that names the dashboard toggle and `verify --discovery`, and the records are still written. The operator's token gets no DNS Settings scope, so the CLI never enables DNSSEC. `verify --discovery` fails until DNS answers carry `AD: true`.
1. **Admin hostname comes from the API origin.** `domain attach` already resolves `--api-url` / `SLINGSHOT_API_URL` for every non-verification attach; the records point at that origin's hostname. An origin that is not `https://` with a hostname `parseHostnameArg` accepts (so not `http://localhost:8787`, not an IP) stops the follow-up with exit 1. The follow-up does nothing for `--verification-host`.
1. **`AttachFollowUp.run` returns an exit code.** `run(ctx): Promise<number>`; `domainAttach` runs follow-ups in order and returns the first non-zero code (a follow-up rate limit is `EXIT.rateLimited`). `AttachContext` gains `verificationHost: boolean` and `adminOrigin: string | null`.
1. **`verify --discovery`.** `slingshot verify --domain <h> --discovery [--api-url <origin>]`: exactly one of `--via`, `--live`, `--discovery`. Needs only the admin origin (no token). Resolves the three records through `https://cloudflare-dns.com/dns-query?name=<n>&type=<SVCB|TXT>&do=1` (the resolver scanners use), requires `Status` 0, a matching answer, and `AD: true`, then runs Decision 9's document checks once. Writes no archive file. Works for the admin host too (`--domain <admin host>`), which is how the admin host's hand-managed records get checked.
1. **SVCB answers in both DoH formats.** The CLI parses presentation format (quoted or unquoted values) and RFC 3597 `\# <len> <hex>` wire format, and compares normalized forms, because Cloudflare's DoH is mid-rollout between them.
1. **Shared constants move, behavior does not.** `VERIFY_USER_AGENT` and `VERIFY_TIMEOUT_MS` move to `packages/cli/src/probe.ts` and are re-exported from `commands/verify.ts`, so the new discovery modules do not import a command module (no import cycle).
1. **ADRs.** 0023 "Agent discovery documents are one AI Catalog built in core" (Decisions 2–5); 0024 "DNS-AID records are written by domain attach after their documents answer 200" (Decisions 6–14). No existing ADR changes.
1. **Shared files touched** (for the #9 rebase): `packages/core/src/discovery.ts` and `src/index.ts` (appended exports), `packages/admin/src/web/app.ts` (inside `registerDiscoveryRoutes` only), `packages/redirect/src/index.ts` (`wellKnown` only), `packages/admin/README.md` (two route-table rows and a new "Agent discovery" section), `packages/redirect/README.md` (two table rows), `packages/cli/README.md`, `CLAUDE.md` (the `cli` clause of the Project Overview's second paragraph only), `docs/adrs/README.md` (two rows appended to the Architecture table). Not touched: `wrangler.toml`, `worker-configuration.d.ts`, the admin app's route wiring in `src/index.ts`/`src/provider.ts`, `.github/settings-names.json`, workflows, migrations.

## Review Focus

1. **A new Custom Domain that is not serving yet.** Right after the attach the shortlink catalog can fail TLS or answer 404 for minutes. Expected: no record is written, the operator is told which URL failed and to run the same `domain attach` again. Tests: Task 5 (12 attempts then exit 1; recovers on attempt 2).
1. **Records that already exist.** A re-run, records added by hand from a runbook (TTL 300, `port="443"` quoted, target without a trailing dot), or a foreign record at an `_agents` name. Expected: equal records are left alone, only missing ones are created, and any conflict writes nothing. Tests: Task 3 (`sameAgentRecord`), Task 5.
1. **DoH answer formats.** SVCB `data` as `\# 37 00 01 …`, as `1 links.example.com. alpn=h3,h2 port=443`, or with quotes; TXT as one or several quoted strings; NXDOMAIN; a CNAME in the answer. Expected: the same verdict for every equivalent form. Tests: Task 3.
1. **DNSSEC not active.** Zone DNSSEC `pending` or `disabled`, or a token that cannot read it. Expected: attach warns and still writes; verify fails with `DNSSEC not validated` until `AD` is true. Tests: Task 4, Task 5.
1. **A redirect Worker that points elsewhere.** `CLOUDFLARE_WORKER_ADMIN_HOSTNAME` empty (catalog 404) or set to another admin host (entries on the wrong host). Expected: attach refuses to publish records that would advertise it; verify fails naming the entry. Tests: Task 2 (404), Task 4 (`is not on`), Task 5.

---

### Task 1: The catalog and record set in core

**Files:**
- Modify: `packages/core/src/discovery.ts` (append), `packages/core/src/index.ts` (append the new names to the `./discovery` export block)
- Test: `packages/core/test/discovery.test.ts`

**Interfaces:**
- Produces: `export const AI_CATALOG_PATHS = ['/.well-known/ai-catalog.json', '/.well-known/ard.json'] as const;` (index 0 is the canonical path the `_catalog` record names); `export const AI_CATALOG_SPEC_VERSION = '0.9';` `export interface AiCatalog` (the shape below); `export function aiCatalog(adminHostname: string): AiCatalog`; `export type AgentRecord = { type: 'SVCB'; name: string; priority: number; target: string; value: string } | { type: 'TXT'; name: string; text: string };` (`target` without a trailing dot); `export const AGENT_SVCB_VALUE = 'alpn="h2,h3" port=443';` `export function agentRecords(hostname: string, adminHostname: string): AgentRecord[]` (order `_index`, `_mcp`, `_catalog`); `export function agentRecordValue(record: AgentRecord): string` (SVCB `1 <target>. <value>`, TXT the text unquoted).

- [ ] **Step 1: Write the failing tests** in `packages/core/test/discovery.test.ts`:
  - `aiCatalog('links.example.com')` `toEqual`:

    ```json
    {
      "specVersion": "0.9",
      "host": {
        "displayName": "Slingshot",
        "identifier": "links.example.com",
        "documentationUrl": "https://github.com/andrewconnell/slingshot#readme"
      },
      "entries": [
        {
          "identifier": "urn:air:links.example.com:slingshot:mcp",
          "displayName": "Slingshot MCP server",
          "description": "Create, edit, search and report on shortlinks. Sign-in is limited to identities on the instance allow-list.",
          "type": "application/mcp-server-card+json",
          "url": "https://links.example.com/.well-known/mcp/server-card.json",
          "representativeQueries": [
            "Create a shortlink for this URL",
            "How many clicks did this shortlink get last month?",
            "Change the destination of a shortlink"
          ]
        },
        {
          "identifier": "urn:air:links.example.com:slingshot:api",
          "displayName": "Slingshot REST API",
          "description": "OpenAPI 3.1 description of the Slingshot admin REST API.",
          "type": "application/vnd.oai.openapi+json",
          "url": "https://links.example.com/openapi.json",
          "representativeQueries": [
            "Where is the OpenAPI description of this shortlink service?",
            "Which REST endpoints manage shortlinks?",
            "How do I call the shortlink API with a token?"
          ]
        }
      ]
    }
    ```

  - Every entry `identifier` matches `/^urn:air:[^:]+:[^:]+:[^:]+$/`, has exactly one of `url`/`data`, and 2 to 5 `representativeQueries`; every entry `url` starts with `https://links.example.com/` and its path is one of `ADMIN_PATHS.mcpServerCard`, `ADMIN_PATHS.openapi`.
  - `AI_CATALOG_PATHS` equals `['/.well-known/ai-catalog.json', '/.well-known/ard.json']`; `AI_CATALOG_SPEC_VERSION` is `'0.9'`.
  - `agentRecords('aconn.me', 'links.example.com')` equals `[{ type: 'SVCB', name: '_index._agents.aconn.me', priority: 1, target: 'links.example.com', value: 'alpn="h2,h3" port=443' }, { type: 'SVCB', name: '_mcp._agents.aconn.me', … same }, { type: 'TXT', name: '_catalog._agents.aconn.me', text: 'url=https://aconn.me/.well-known/ai-catalog.json' }]`.
  - `agentRecords('links.example.com', 'links.example.com')[2]` text is `url=https://links.example.com/.well-known/ai-catalog.json`; `agentRecords('aka.codedeploygo.live', …)[0].name` is `_index._agents.aka.codedeploygo.live`.
  - `agentRecordValue` of the three: `1 links.example.com. alpn="h2,h3" port=443` (twice) and `url=https://aconn.me/.well-known/ai-catalog.json`.
- [ ] **Step 2: Run** `npm test -w packages/core` → FAIL (`aiCatalog` is not exported).
- [ ] **Step 3: Implement** in `discovery.ts`, building URLs from `ADMIN_PATHS` and `AI_CATALOG_PATHS[0]`; append the new names to `index.ts`'s `./discovery` export list.
- [ ] **Step 4: Run** `npm run typecheck -w packages/core && npm run test:coverage -w packages/core` → PASS, 100.
- [ ] **Step 5: Commit** — title `feat(core): build the AI catalog and agent records`, bullets `- add aiCatalog, the AI Catalog v0.9 manifest for the admin host`, `- add agentRecords, the DNS-AID record set for a hostname`, footer `related #8`.

### Task 2: Serve the catalog on both Workers

**Files:**
- Modify: `packages/admin/src/web/app.ts` (`registerDiscoveryRoutes` only), `packages/redirect/src/index.ts` (`wellKnown` only)
- Test: `packages/admin/test/discovery.test.ts`, `packages/redirect/test/well-known.test.ts`

**Interfaces:**
- Consumes: `aiCatalog`, `AI_CATALOG_PATHS` from `@andrewconnell/slingshot-core` (Task 1).

- [ ] **Step 1: Write the failing admin tests** (`discovery.test.ts`): add both `AI_CATALOG_PATHS` to the existing `it.each` tables for "serves publicly with CORS and caching" (content type `application/json`), HEAD and the CORS preflight; new `it.each(AI_CATALOG_PATHS)` "serves the core AI catalog": body `toEqual(aiCatalog('example.test'))`; new test "the AI catalog names only documents that exist": every entry `url`'s path answers 200 through `get`; `GET /.well-known/ai-catalog.json/x` → 404.
- [ ] **Step 2: Write the failing redirect tests** (`well-known.test.ts`): `it.each(['/.well-known/ai-catalog.json', '/.well-known/ai-catalog.json/', '/.well-known/ard.json'])` → 200, `content-type` `application/json; charset=utf-8`, `access-control-allow-origin` `*`, `cache-control` `no-store`, body `toEqual(aiCatalog('links.example.com'))`, `points` `[]`; HEAD → 200 with that content type; `it.each(['', 'links.example.com/x'])` admin hostname → 404 for `/.well-known/ai-catalog.json`; in "other /.well-known paths" replace `'/.well-known/ai-catalog.json'` with `'/.well-known/ai-catalog.json/x'` and add `'/.well-known/ard.json/x'`.
- [ ] **Step 3: Run** `npm test -w packages/admin && npm test -w packages/redirect` → FAIL (404s).
- [ ] **Step 4: Implement.** Admin: add `...AI_CATALOG_PATHS` to the CORS `paths` list and register `app.get(path, (c) => c.json(aiCatalog(new URL(adminOrigin(c.env)).hostname), 200, { 'Cache-Control': PUBLIC_CACHE }))` for each. Redirect: in `wellKnown`, for `parsed.kind === 'well-known'` with `parsed.name` `'ai-catalog.json'` or `'ard.json'` and a valid admin hostname, return `json(aiCatalog(env.CLOUDFLARE_WORKER_ADMIN_HOSTNAME), { 'access-control-allow-origin': '*' })`; keep the `api-catalog` branch as is; everything else stays `notFound()`.
- [ ] **Step 5: Run** `npm run typecheck && npm run test:coverage -w packages/admin && npm run test:coverage -w packages/redirect` → PASS, 100.
- [ ] **Step 6: Commit** — title `feat: serve the AI catalog on both Workers`, bullets `- answer /.well-known/ai-catalog.json and ard.json on the admin host`, `- answer both on every shortlink domain, pointing at the admin host`, footer `related #8`.

### Task 3: DNS record parsing and DoH lookups in the CLI

**Files:**
- Create: `packages/cli/src/discovery/dns.ts`
- Test: `packages/cli/test/discovery-dns.test.ts`

**Interfaces:**
- Consumes: `AgentRecord`, `agentRecordValue` from `@andrewconnell/slingshot-core/discovery`; `fetchJson` (`src/http.ts`); `isObj` (`src/json.ts`).
- Produces:
  - `export interface Svcb { priority: number; target: string; params: Record<string, string> }` — `target` lowercase without the trailing dot (`.` for the root); params keyed by lowercase name; `alpn` as a comma list; `port` as a decimal string; an unknown wire key `N` as `key<N>` with a lowercase hex value.
  - `parseSvcb(data: string): Svcb | null` — presentation (`<priority> <target> [key[=value]]…`, one pair of surrounding double quotes stripped from a value) or RFC 3597 (`\# <len> <hex…>`, hex possibly space-separated: priority u16, target as wire labels, then params `key u16, length u16, value`; `alpn` value is length-prefixed ids; `port` u16). Returns `null` for a priority outside 0–65535, a duplicate key, a declared length that differs from the bytes, truncated data or non-hex.
  - `normalizeSvcb(s: Svcb): string` — `<priority> <target> ` then params sorted by key as `key=value`, `alpn` ids sorted; for example `1 links.example.com alpn=h2,h3 port=443`.
  - `txtText(data: string): string` — joins every double-quoted character-string (handling `\"` and `\\`); unquoted input returned as is.
  - `sameAgentRecord(type: string, content: string, record: AgentRecord): boolean` — true when `type` equals `record.type` and the normalized SVCB (via `parseSvcb` of both sides, the expected side from `agentRecordValue`) or the TXT text (via `txtText`) is equal.
  - `export const DOH_URL = 'https://cloudflare-dns.com/dns-query';` `export type DohResult = { status: number; authenticated: boolean; answers: Array<{ type: number; data: string }> } | { error: string };` `resolveDoh(deps: Deps, name: string, type: 'SVCB' | 'TXT'): Promise<DohResult>` — `GET ${DOH_URL}?name=${encodeURIComponent(name)}&type=${type}&do=1` with `accept: application/dns-json`, `fetchJson` policy `{ maxAttempts: 3, retryOn403: false }`; any thrown error, a non-2xx, or a body without a numeric `Status` → `{ error: 'lookup failed' }`; answers without a numeric `type` or string `data` are dropped.
  - `checkAgentRecord(result: DohResult, record: AgentRecord): { ok: boolean; detail: string }` — in order: `error` → `lookup failed`; `status === 3` → `not found (NXDOMAIN)`; other non-zero → `DNS status <n>`; no answer of type 64 (SVCB) or 16 (TXT) → `not found`; no matching answer → `found <first answer's data>, expected <agentRecordValue(record)>`; match but `authenticated` false → `DNSSEC not validated`; else ok with detail `<agentRecordValue(record)> (DNSSEC validated)`.

- [ ] **Step 1: Write the failing tests** (`discovery-dns.test.ts`), with `HEX = '\\# 37 00 01 05 6c 69 6e 6b 73 07 65 78 61 6d 70 6c 65 03 63 6f 6d 00 00 01 00 06 02 68 32 02 68 33 00 03 00 02 01 bb'` (the wire form of `1 links.example.com. alpn="h2,h3" port=443`):
  - `normalizeSvcb(parseSvcb(x)!)` is `1 links.example.com alpn=h2,h3 port=443` for each of `1 links.example.com. alpn="h2,h3" port=443`, `1 Links.Example.com alpn=h3,h2 port="443"`, `HEX`, and `HEX` with the spaces after `37` removed.
  - `parseSvcb('0 .')` → `{ priority: 0, target: '.', params: {} }`; `parseSvcb('1 a.example. key65000=ab')` keeps `key65000`.
  - `null` for: `''`, `'x a.example.'`, `'70000 a.example.'`, `'1 a.example. port=1 port=2'`, `HEX` with the declared length `36`, `'\\# 3 00 01'`, `'\\# 2 zz zz'`.
  - `txtText('"url=https://a.example/x"')` → `url=https://a.example/x`; `txtText('"a" "b"')` → `ab`; `txtText('"a\\"b"')` → `a"b`; `txtText('plain')` → `plain`.
  - `sameAgentRecord('SVCB', '1 links.example.com. alpn="h2,h3" port="443"', rec[0])` true; with target `www.example.com.` false; `('TXT', '"url=https://aconn.me/.well-known/ai-catalog.json"', rec[2])` true; `('CNAME', 'x.example', rec[0])` false (`rec = agentRecords('aconn.me', 'links.example.com')`).
  - `resolveDoh` requests exactly `GET https://cloudflare-dns.com/dns-query?name=_index._agents.aconn.me&type=SVCB&do=1` with header `accept: application/dns-json` and maps `{ Status: 0, AD: true, Answer: [{ type: 5, data: 'x.' }, { type: 64, data: HEX }, { type: 64 }] }` to `{ status: 0, authenticated: true, answers: [{ type: 5, data: 'x.' }, { type: 64, data: HEX }] }`; a 500 three times → `{ error: 'lookup failed' }` with two sleeps; a body `{}` → `lookup failed`; a network failure → `lookup failed`.
  - `checkAgentRecord` returns each detail string above, including `found 1 www.example.com. alpn=h2 port=443, expected 1 links.example.com. alpn="h2,h3" port=443` and, for the TXT record with `AD: false`, `DNSSEC not validated`.
- [ ] **Step 2: Run** `npm test -w packages/cli -- discovery-dns` → FAIL (module not found).
- [ ] **Step 3: Implement** `dns.ts` per the interfaces.
- [ ] **Step 4: Run** `npm run typecheck -w packages/cli && npm run test:coverage -w packages/cli` → PASS, 100.
- [ ] **Step 5: Commit** — title `feat(cli): parse and resolve agent DNS records`, bullets `- parse SVCB answers in presentation and RFC 3597 form`, `- resolve records over DoH and require DNSSEC validation`, footer `related #8`.

### Task 4: Document checks and `verify --discovery`

**Files:**
- Create: `packages/cli/src/probe.ts`, `packages/cli/src/discovery/documents.ts`, `packages/cli/src/discovery/verify.ts`
- Modify: `packages/cli/src/commands/verify.ts` (move the two constants out and re-export them; add `--discovery`), `packages/cli/src/main.ts` (USAGE `verify` lines)
- Test: `packages/cli/test/discovery-documents.test.ts`, `packages/cli/test/discovery-verify.test.ts`, `packages/cli/test/verify.test.ts` (the changed usage message), `packages/cli/test/main.test.ts` (USAGE)

**Interfaces:**
- Consumes: Task 1 (`aiCatalog`, `agentRecords`, `agentRecordValue`, `AI_CATALOG_PATHS`, `ADMIN_PATHS`); Task 3 (`resolveDoh`, `checkAgentRecord`).
- Produces:
  - `src/probe.ts`: `VERIFY_USER_AGENT`, `VERIFY_TIMEOUT_MS` (moved verbatim; `commands/verify.ts` does `export { VERIFY_USER_AGENT, VERIFY_TIMEOUT_MS } from '../probe.ts'`).
  - `documents.ts`: `export interface DocumentCheck { url: string; ok: boolean; detail: string }`; `checkDocuments(deps: Deps, hostname: string, adminHostname: string): Promise<DocumentCheck[]>` — GETs, in order and without repeating a URL: `https://<hostname>/.well-known/ai-catalog.json`, `https://<admin>/.well-known/ai-catalog.json`, `https://<admin>/.well-known/mcp/server-card.json`, then every entry `url` (string) of the catalogs, in order. Each request: `redirect: 'manual'`, `user-agent: VERIFY_USER_AGENT`, `AbortSignal.timeout(VERIFY_TIMEOUT_MS)`. Details: `200`; `answered <status>`; `timed out`; `request failed`; for a catalog URL also `not JSON`, `lists no entries` (no non-empty `entries` array), `entry <url> is not on <admin>` (an entry `url` not starting with `https://<admin>/`). A failed catalog contributes no entry URLs.
  - `discovery/verify.ts`: `verifyDiscovery(deps: Deps, hostname: string, apiUrlFlag: string | undefined): Promise<number>`.
  - `commands/verify.ts`: options gain `discovery: { type: 'boolean' }`; the usage error becomes `Pass exactly one of --via <hostname>, --live or --discovery.`; with `--discovery` it returns `verifyDiscovery(deps, host, values['api-url'])` before touching the archive, short.io or the API token.

- [ ] **Step 1: Write the failing document tests** (`discovery-documents.test.ts`, `fakeFetch`; `CAT = aiCatalog('links.example.com')`): all 200 → 4 checks (`aconn.me` catalog, admin catalog, server card, `/openapi.json`; the server card is not repeated) all `ok`, detail `200`; the request headers carry the user agent; `checkDocuments(deps, 'links.example.com', 'links.example.com')` → 3 checks; shortlink catalog 404 → that check `answered 404` and the admin catalog's entries are still checked; a 301 → `answered 301`; body `not json` → `not JSON`; `{ entries: [] }` → `lists no entries`; a catalog built for `other.example` → `entry https://other.example/.well-known/mcp/server-card.json is not on links.example.com`; a fetch that rejects with a `TimeoutError` `DOMException` → `timed out`; a `TypeError` → `request failed`.
- [ ] **Step 2: Write the failing command tests** (`discovery-verify.test.ts`, through `main(['verify', '--domain', 'aconn.me', '--discovery'], deps)` with `env: { SLINGSHOT_API_URL: 'https://links.example.com' }` and no token):
  - All records `{ Status: 0, AD: true, Answer: [...] }` (the two SVCB answers in different formats: `HEX` from Task 3 and `1 links.example.com. alpn=h2,h3 port=443`; the TXT `"url=https://aconn.me/.well-known/ai-catalog.json"`) and all documents 200 → exit 0, stdout exactly:

    ```text
    PASS SVCB _index._agents.aconn.me: 1 links.example.com. alpn="h2,h3" port=443 (DNSSEC validated)
    PASS SVCB _mcp._agents.aconn.me: 1 links.example.com. alpn="h2,h3" port=443 (DNSSEC validated)
    PASS TXT _catalog._agents.aconn.me: url=https://aconn.me/.well-known/ai-catalog.json (DNSSEC validated)
    PASS GET https://aconn.me/.well-known/ai-catalog.json: 200
    PASS GET https://links.example.com/.well-known/ai-catalog.json: 200
    PASS GET https://links.example.com/.well-known/mcp/server-card.json: 200
    PASS GET https://links.example.com/openapi.json: 200
    aconn.me: 7 checks, 0 failures.
    ```

  - `AD: false` on all three → three `FAIL … : DNSSEC not validated` lines, `aconn.me: 7 checks, 3 failures.`, exit 1.
  - `Status: 3` for `_mcp` → `FAIL SVCB _mcp._agents.aconn.me: not found (NXDOMAIN)`; the server card 404 → `FAIL GET https://links.example.com/.well-known/mcp/server-card.json: answered 404`; exit 1.
  - `--api-url https://links.example.com` works without `SLINGSHOT_API_URL`; `--domain links.example.com --discovery` → 6 checks.
  - Usage (exit 2): `--discovery --via v.example` and `--discovery --live` → `Pass exactly one of --via <hostname>, --live or --discovery.`; `--api-url http://localhost:8787` → `--discovery needs the https admin origin in --api-url or SLINGSHOT_API_URL.`; no API URL at all → the existing `Pass --api-url or set SLINGSHOT_API_URL.`
  - In `verify.test.ts`, update the two expectations of the old usage message. In `main.test.ts`, USAGE contains `--discovery`.
- [ ] **Step 3: Run** `npm test -w packages/cli` → FAIL.
- [ ] **Step 4: Implement.** `verifyDiscovery`: origin via `parseApiOrigin(readSetting(deps, flag, 'SLINGSHOT_API_URL', 'api-url'))`; the hostname must be `https:` and pass `parseHostnameArg`, else the usage error above. For each of `agentRecords(host, admin)` in order: `checkAgentRecord(await resolveDoh(deps, r.name, r.type), r)` → `PASS|FAIL <type> <name>: <detail>`; then `checkDocuments` → `PASS|FAIL GET <url>: <detail>`; then `<host>: <n> checks, <f> failures.` (`plural` for `check`/`checks` and `failure`/`failures`); exit 1 on any failure. USAGE `verify` second line becomes `                  (--via <verify hostname> before, --live after, --discovery for agent records)`.
- [ ] **Step 5: Run** `npm run typecheck -w packages/cli && npm run test:coverage -w packages/cli` → PASS, 100.
- [ ] **Step 6: Commit** — title `feat(cli): verify agent discovery records`, bullets `- add verify --discovery: DoH, DNSSEC and every named URL`, `- check the AI catalogs and the documents they list`, footer `related #8`.

### Task 5: `domain attach` writes the DNS-AID records

**Files:**
- Create: `packages/cli/src/discovery/attach.ts`
- Modify: `packages/cli/src/commands/domain-attach.ts` (context fields, `run` return type, `runFollowUps`, `ATTACH_FOLLOW_UPS`), `packages/cli/src/cloudflare/client.ts` (`NewDnsRecord`, `getDnssecStatus`)
- Test: `packages/cli/test/discovery-attach.test.ts`, `packages/cli/test/domain-attach.test.ts`, `packages/cli/test/cloudflare-client.test.ts`

**Interfaces:**
- Consumes: Task 1 (`agentRecords`, `agentRecordValue`), Task 3 (`sameAgentRecord`), Task 4 (`checkDocuments`).
- Produces:
  - `client.ts`: `NewDnsRecord.content` becomes optional and gains `data?: { priority: number; target: string; value: string }`; `getDnssecStatus(zoneId: string): Promise<string>` — `GET /zones/<id>/dnssec`, returns `result.status`, `CloudflareError(UNEXPECTED_ANSWER)` when it is not a string.
  - `domain-attach.ts`: `AttachContext` gains `verificationHost: boolean` and `adminOrigin: string | null` (`slingshot?.apiUrl ?? null`); `AttachFollowUp.run(ctx): Promise<number>`; `runFollowUps` returns the first non-zero result, else `EXIT.ok`; `ATTACH_FOLLOW_UPS = [AGENT_RECORDS_FOLLOW_UP]` (the "Issue #8 adds…" comment goes).
  - `attach.ts`: `export const AGENT_RECORD_TTL = 3600; export const DOCUMENT_ATTEMPTS = 12; export const DOCUMENT_RETRY_MS = 10000; export const AGENT_RECORDS_FOLLOW_UP: AttachFollowUp` with `name: 'agent-discovery-records'`. Imports from `domain-attach.ts` are `import type` only.
- `run(ctx)` in order:
  1. `ctx.verificationHost` → return `EXIT.ok` with no request and no output.
  1. Admin hostname from `ctx.adminOrigin`: `null`, not `https:`, or rejected by `parseHostnameArg` → stderr `Agent discovery records need the https admin origin in --api-url or SLINGSHOT_API_URL.`, return `EXIT.problems`.
  1. DNSSEC: `getDnssecStatus(zone.id)`; not `active` → stderr `DNSSEC is <status> on zone <zone>. Agents treat DNS-AID records as unvalidated without it: enable DNSSEC in the Cloudflare dashboard (DNS > Settings), then run slingshot verify --domain <host> --discovery.`; a `CloudflareError` → stderr `Could not read the DNSSEC status of zone <zone>: <message>` where `<message>` is the error's message with trailing dots removed and one `.` added (what `sentence()` in `domain-attach.ts` does; `attach.ts` keeps its own two-line copy, because importing a value from `domain-attach.ts` would make a runtime import cycle). Continue either way.
  1. For each record, `listDnsRecords(zone.id, record.name)`: no records → missing; every record satisfies `sameAgentRecord` → published; anything else → conflict. Any conflict → stderr `<n> DNS <record|records> conflict with the agent discovery records for <host>:`, one line per record `  <type> <name> → <content>`, then `Fix or delete them in the Cloudflare dashboard, then run slingshot domain attach <host> again.`; return `EXIT.problems`, nothing written.
  1. None missing → stdout `Agent discovery records for <host> are already published.`; return ok.
  1. `ctx.dryRun` → stdout `Would create <type> <name> → <agentRecordValue>` per missing record; return ok (no document probe).
  1. Up to `DOCUMENT_ATTEMPTS` times: `checkDocuments(deps, host, admin)`; all ok → go on; else `deps.sleep(DOCUMENT_RETRY_MS)` between attempts. Still failing → stderr `Agent discovery records for <host> were not published, because these documents do not answer 200:`, `  <url>: <detail>` per failure, `Run slingshot domain attach <host> again once they do.`; return `EXIT.problems`.
  1. Create each missing record in order with Decision 7's body (SVCB `target` with a trailing dot). Each success → stdout `Created <type> <name> → <agentRecordValue>`. A `RateLimitedError` → stderr `Cloudflare rate limited the request. Created <k> of <m> agent discovery records. Run the same command again later.`, return `EXIT.rateLimited`; another error → stderr `Created <k> of <m> agent discovery records. <sentence(error)> Run slingshot domain attach <host> again to finish.`, return `EXIT.problems`.
  1. stdout `Check them with: slingshot verify --domain <host> --discovery`; return ok.

- [ ] **Step 1: Adjust the existing tests** in `domain-attach.test.ts`: every direct `domainAttach(args, deps)` call that reaches a successful attach passes `[]` as the third argument; the follow-up stubs return `Promise.resolve(0)`; the context assertion includes `verificationHost: false` and `adminOrigin: 'https://links.example.com'`; replace "ships no follow-ups yet" with `expect(ATTACH_FOLLOW_UPS.map((f) => f.name)).toEqual(['agent-discovery-records'])`; add "returns the first failing follow-up's code" (follow-ups returning `1` then never called second → `1`, second not run); a `main(['domain', 'attach', …])` test that succeeds gets the three `_agents` listings answering already-published records plus `GET …/zones/z1/dnssec` → `{ status: 'active' }`.
- [ ] **Step 2: Write the failing tests** (`discovery-attach.test.ts`, `fakeFetch` with the attach routes from `domain-attach.test.ts`, `env` with `SLINGSHOT_API_URL: 'https://links.example.com'`; listing routes `GET https://api.cloudflare.com/client/v4/zones/z1/dns_records?name=_index._agents.aconn.me&per_page=100` and the `_mcp`, `_catalog` ones; `GET …/zones/z1/dnssec`; document routes answering `aiCatalog('links.example.com')` and `{}`):
  - Fresh attach, nothing published, DNSSEC `active`, documents 200 → exit 0; exactly three POSTs to `…/zones/z1/dns_records` with bodies `toEqual` Decision 7's (`name` `_index._agents.aconn.me`, `_mcp._agents.aconn.me`, `_catalog._agents.aconn.me`; target `links.example.com.`; TXT content `"url=https://aconn.me/.well-known/ai-catalog.json"`); stdout ends with the three `Created …` lines and the `Check them with` line.
  - Shortlink catalog 404 on every attempt → exit 1, no POST, `deps.sleeps` is eleven `10000`s, stderr names `https://aconn.me/.well-known/ai-catalog.json: answered 404`.
  - Shortlink catalog 404 then 200 → one sleep, three POSTs, exit 0.
  - All three already published (SVCB content `1 links.example.com alpn="h2,h3" port="443"`, `ttl: 300`; TXT content quoted) → no POST, no document request, stdout `Agent discovery records for aconn.me are already published.`, exit 0.
  - Only `_catalog` published → two POSTs.
  - `_index` holds `1 www.example.com. alpn="h2" port=443`, or `_mcp` holds a CNAME → exit 1, no POST, no document request, stderr lists the record.
  - `--dry-run` on an unattached host → only GETs, three `Would create …` lines after `Would attach …`, no document request, exit 0.
  - `--verification-host` with `SLINGSHOT_API_TOKEN` unset → no `_agents` listing and no DNSSEC request, exit 0.
  - `SLINGSHOT_API_URL: 'http://localhost:8787'` → exit 1 with the https message, no POST.
  - DNSSEC `pending` → the warning on stderr, three POSTs, exit 0. DNSSEC read answering `{ success: false, errors: [{ code: 10000, message: 'Authentication error' }] }` (403) → `Could not read the DNSSEC status of zone aconn.me: Cloudflare: Authentication error.`, three POSTs, exit 0.
  - Second POST answers 400 with an error → exit 1, one `Created` line, stderr `Created 1 of 3 agent discovery records. Cloudflare: <message>. Run slingshot domain attach aconn.me again to finish.`
  - First POST answers 429 every time → exit 3, stderr starts `Cloudflare rate limited the request. Created 0 of 3`.
  - Already attached host (`workerRoute` lists `slingshot-redirect`) → follow-up still runs and creates the missing records.
  - `cloudflare-client.test.ts`: `createDnsRecord` with `data` sends it in the JSON body; `getDnssecStatus` → `'active'`; a result without `status` → `Cloudflare sent an answer in an unexpected shape.`
- [ ] **Step 3: Run** `npm test -w packages/cli` → FAIL.
- [ ] **Step 4: Implement** per the interfaces and the ordered `run` steps.
- [ ] **Step 5: Run** `npm run typecheck -w packages/cli && npm run test:coverage -w packages/cli && npm run build -w packages/cli` → PASS, 100, bundle built.
- [ ] **Step 6: Commit** — title `feat(cli): write DNS-AID records on domain attach`, bullets `- create the _index, _mcp and _catalog _agents records`, `- publish only after the named documents answer 200`, `- refuse on a conflicting record and warn when DNSSEC is off`, footer `related #8`.

### Task 6: Docs, ADRs and whole-issue verification

**Files:**
- Create: `docs/adrs/0023-agent-discovery-documents-are-one-ai-catalog-built-in-core.md`, `docs/adrs/0024-dns-aid-records-are-written-by-domain-attach-after-their-documents-answer-200.md`
- Modify: `docs/adrs/README.md` (append two rows to the Architecture table), `packages/admin/README.md`, `packages/redirect/README.md`, `packages/cli/README.md`, `CLAUDE.md`

Content:
- ADR 0023: Decisions 2–5; options per-host catalogs, a nested-catalog pointer on shortlink domains, one document from core (chosen); the spec versions from the Tech Stack line; follow-up: revisit `specVersion`, the media types and dropping the `ai-catalog.json` path when ARD and AI Catalog settle. README row keywords: `ai-catalog.json`, `ard.json`, AI Catalog v0.9, `urn:air`, `representativeQueries`, `application/json`, CORS, one document.
- ADR 0024: Decisions 6–14; options records by hand from a runbook, the admin Worker writing DNS (rejected: no Cloudflare token in the admin Worker, spec "Domains"), the CLI after the attach (chosen); the unregistered SvcParamKeys constraint; DNSSEC warn-not-block; follow-ups: `_entries._agents` SVCB once ARD's DNS binding settles, richer SVCB keys once IANA assigns them, Zonekeeper declaring these records. README row keywords: `_index`, `_mcp`, `_catalog`, SVCB, `alpn`/`port` only, TTL 3600, conflict refuses, 12 × 10 s, DNSSEC warns, DoH `AD`, RFC 3597.
- `packages/admin/README.md`: route-table rows `| /.well-known/ai-catalog.json | AI catalog (ARD) | no |` and `| /.well-known/ard.json | AI catalog (ARD), same document | no |`; new section "Agent discovery" with the record table for the admin host (spec's three rows with `links.example.com`), who writes them (the admin zone's owner, by hand or DNS-as-code; Slingshot does not), DNSSEC, and `slingshot verify --domain <admin host> --discovery`.
- `packages/redirect/README.md`: rows for `/.well-known/ai-catalog.json` and `/.well-known/ard.json` (the AI catalog built from `CLOUDFLARE_WORKER_ADMIN_HOSTNAME`, `404` while it is empty or not a hostname); `other /.well-known/*` stays.
- `packages/cli/README.md`: the intro's "talks to nothing else" sentence names `cloudflare-dns.com` (DoH) and the discovery GETs; command rows for `verify --domain <host> --discovery` and the `domain attach` row's records; a "Agent discovery records" section (what is written, the order rule and the 2-minute wait, conflicts, DNSSEC with the dashboard path, rollback by deleting the three records); `SLINGSHOT_API_URL` used by `verify --discovery` without a token; cutover runbook: after the attach step, "enable DNSSEC on the zone if it is not on" and "`slingshot verify --domain <host> --discovery`".
- `CLAUDE.md`: in the Project Overview's second paragraph, edit only the `cli` parenthesis: add "the DNS-AID records that `domain attach` writes" after "cutover verification", and extend its last clause to say that `verify` also probes the shortlink domains, the verify hostname and, with `--discovery`, DNS-over-HTTPS. Nothing else in the file changes.

- [ ] **Step 1: Write the ADRs and docs** as listed (prose unwrapped, `1.` lists, no instance values, no link into the private repo).
- [ ] **Step 2: Check links** — `ls` each new relative link target; `git diff --stat` touches only the files listed in this plan.
- [ ] **Step 3: Whole-issue verification in a clean clone**

```bash
dir="$(mktemp -d)/verify-008"
git clone --quiet "$(git rev-parse --show-toplevel)" "$dir"
cd "$dir" && git checkout --quiet issue-008-agent-discovery
npm ci
npm run typecheck && npm test
for p in core redirect admin cli; do npm run test:coverage -w "packages/$p"; done
npm run build -w packages/cli
npm run typecheck:scripts && npm run test:scripts
npm run lint:workflows && npm run lint:workflows:security && npm run actions:lock:verify
git status --porcelain   # expected: empty
```

  Expected: every command exits 0; every coverage summary 100.
- [ ] **Step 4: ADR check** (`.claude/rules/ADR.md`): list any decision made during execution that 0023/0024 do not capture, and amend them before the commit.
- [ ] **Step 5: Commit** — title `docs: document agent discovery`, bullets `- add ADRs 0023 and 0024`, `- document the AI catalog, the DNS-AID records and verify --discovery`, footer `closes #8`.
