# Slingshot: a self-operated shortlink service on Cloudflare

- Issue: #1066 in the andrewconnell.com repo (spike: replace short.io shortlink domains)
- Status: Approved
- Date: 2026-12-12
- Home: this document is the spike's write-up. It lives in the `andrewconnell/slingshot` repo as that repo's founding design.

## Intent

Andrew runs five shortlink domains on short.io. Slingshot replaces short.io with a service he owns and operates on his own Cloudflare account. It is built as a product from day one: open source, multi-domain, with a data model that can later hold separate customers if it becomes a hosted service he sells. Its first and only customer for now is Andrew.

Why now, in Andrew's words and decisions: own the links and their data, get the features he uses without the ones he doesn't, make it very friendly to AI agents (an MCP server with MCP Apps is the primary way to manage it), and publish it as a public project to write about.

## Goals

- Serve every existing short.io link on all five domains, with identical slugs (case preserved) and destinations, so no published link breaks.
- Keep click history from short.io, as far as its API allows.
- Manage everything through an MCP server with MCP Apps, built on a REST API that the CLI and a future dashboard also use.
- Run entirely on Cloudflare. No Azure resources; Azure is only a destination for OpenTelemetry export.
- Be agent-friendly in the discovery sense: an agent that knows only the admin host, or only a shortlink domain, can find the API and MCP server and sign in on its own, through DNS (DNS-AID records, authenticated by DNSSEC) as well as `/.well-known` documents. This mirrors what andrewconnell.com already publishes (the DNS agent discovery runbook and the DNS-AID design spec in the andrewconnell.com repo).
- Be publishable: a stranger with a Cloudflare account can deploy it from the README.

## Non-goals (v1)

- A web dashboard. The REST API is designed so one can be added later.
- Multi-tenant sign-up, billing, or customer-owned domains in other Cloudflare accounts (Cloudflare for SaaS custom hostnames). The data model allows them; nothing else is built.
- Device targeting, geo targeting, password-protected links, A/B rotation, link-in-bio pages. These are skipped, not deferred. Andrew confirmed none of his live short.io links use them, so skipping them changes no existing link's behavior. The slug inventory still reports any link that does, as a cheap safety check.
- Public link listings (`llms.txt` or feeds of links). Links are not enumerable.
- DNS-as-code. That is a separate project, **Zonekeeper**, extracted from the andrewconnell.com repo's DNS-as-code unit into its own repo and brainstormed separately.

## Anti-goals

The project fails, even if it technically works, if:

- any existing shortlink stops working or changes destination at cutover;
- a slug's case is changed or folded (`aconn.me/7YpFM7` and `aconn.me/7ypfm7` are different links);
- redirects are noticeably slower than short.io's;
- click history is silently lost (losing it knowingly, with an archive kept, is acceptable);
- an admin deploy can break redirects;
- it needs anything outside Cloudflare to run.

## Constraints

- **Cloudflare only.** Workers, D1, KV, Analytics Engine, Durable Objects (needed by the Agents SDK's MCP server), Cron Triggers. No containers (see Approaches).
- **Plan.** Assume the Workers Paid plan ($5/month) in production. KV's free tier allows only 1,000 writes a day, and the health check needs more subrequests than the free tier allows.
- **Same account.** A Worker can serve only zones in its own Cloudflare account, and D1 and KV cannot be shared across accounts. Three domains are already in Andrew's personal account (`aconn.me`, `andrewconnell.social`, `codedeploygo.live`). `vtns.io` and `voitanos.social` are in the Voitanos account; **Andrew will move both zones into his personal account** before their cutover. That move is an operator task, outside the build.
- **Repo.** Public from day one, MIT license, TypeScript with `strict: true`. Secrets live only in Cloudflare and GitHub settings.
- **Names.** Product and repo `slingshot` (`andrewconnell/slingshot`); npm packages scoped `@andrewconnell/slingshot-*`, because the bare name is likely taken. Admin host: `links.andrewconnell.com`.
- **Privacy.** No IP addresses or other personal data stored for clicks.

## Domains in scope

| Domain | Cloudflare account today | Cutover order |
|---|---|---|
| `aconn.me` | Andrew Connell | 1 |
| `andrewconnell.social` | Andrew Connell | 2 |
| `aka.codedeploygo.live` (subdomain of zone `codedeploygo.live`) | Andrew Connell | 2 |
| `vtns.io` | Voitanos (moving) | 3 |
| `voitanos.social` | Voitanos (moving) | 3 |

## Approaches considered

1. **Two Workers, D1 as source of truth, KV as a read-through cache. Chosen.** A redirect Worker serves the shortlink domains; an admin Worker serves `links.andrewconnell.com`. Redirects are as fast as possible and isolated from admin deploys. Cost: two deploys.
1. **One Worker for both sides.** One fewer resource, but the redirect path would carry the whole admin bundle (OAuth, MCP, OpenAPI), start slower, and be redeployed by every admin change. Rejected.
1. **Two Workers, D1 only with read replicas, no KV.** Simpler, but redirects are slower than KV, which is built for hot key lookups, and it leans on newer D1 read replication. Rejected; KV as a disposable cache keeps most of the simplicity.
1. **Durable Objects as the link store.** Strongly consistent, but every redirect would travel to the one location its object lives in. Rejected for latency.
1. **Cloudflare Containers for the admin side.** Familiar from the Azure Container Apps services on andrewconnell.com and cheap (under $1 to about $8 a month). Rejected: containers cannot bind D1, KV or Analytics Engine directly, cold starts are 1–3 seconds, they add an image registry and Dockerfile, and they force self-hosters onto the paid plan. Nothing in scope needs a full runtime.
1. **Azure for telemetry and storage.** Andrew's first instinct. Rejected: requiring Cloudflare plus Azure is a much heavier setup for anyone else, and edge-native analytics is cheaper. Azure remains an OpenTelemetry destination.

## Architecture

```text
            shortlink domains                         links.andrewconnell.com
   (aconn.me, vtns.io, ...)                     (REST API, MCP, OAuth, discovery)
                 │                                           │
        ┌────────▼────────┐                        ┌─────────▼─────────┐
        │ redirect Worker │                        │   admin Worker    │
        │  (no auth code) │                        │ Hono + Agents SDK │
        └──┬─────┬─────┬──┘                        └──┬─────┬──────┬───┘
           │     │     │   writes on create/edit/delete │     │      │
           │     │     └──────────────► KV ◄────────────┘     │      │
           │     └─────── miss ───────► D1 ◄──────────────────┘      │
           └──── click/404 event ─────► Analytics Engine ◄── SQL ────┘
                                                      crons: roll-up, health, expiry
```

One repo, a workspace with these packages:

- `redirect`: the redirect Worker.
- `admin`: the admin Worker (REST API, MCP server and MCP Apps, OAuth, discovery documents, crons).
- `core`: shared types, validation schemas, slug rules, D1 queries, the KV record shape. Both Workers depend on it.
- `cli`: the `slingshot` command: short.io import, history import, cutover verification, CSV export and apply. It talks only to the REST API.

### Storage

- **D1** is the source of truth for everything.
- **KV** holds link records for the redirect Worker, keyed by `domain + slug`. It is a disposable cache: emptying it breaks nothing.
  - On a KV miss, the redirect Worker reads D1, serves the redirect, and writes the record to KV with a 14-day expiry (without delaying the response).
  - The admin Worker writes the record to KV on create and edit (14-day expiry) and deletes it on delete, so new and edited links are fast from their first click.
  - Edits can take up to about a minute to reach every location, because KV is eventually consistent. This is accepted.
  - Unknown slugs are never written to KV (each would cost a write, and scanners try thousands). Not-found results are cached for a few minutes in the per-location Cache API instead, so scans don't hammer D1. Creating a link must not be blocked by a cached not-found for longer than that window.
  - Domain configuration (root destination, fallback) is cached the same way as links.
- **Analytics Engine** receives one event per click and per not-found request. It keeps about 3 months.
- **D1 daily roll-ups** are the long-term store for click counts, written by a nightly cron from Analytics Engine, and are also where imported short.io history lives.

### Data model (sketch)

The builder owns exact columns and indexes. The shape that matters:

- `account`: owns domains, templates, tokens. One row (Andrew) in v1.
- `identity`: an OAuth sign-in (provider, subject) mapped to an account. Only identities on an allow-list may sign in.
- `domain`: hostname, account, root destination (for requests to `/`), fallback behavior for unknown slugs (redirect to a URL, or a plain 404 page), default template.
- `link`: domain, slug (case-sensitive, unique per domain), destination URL, title, tags, UTM parameters (source, medium, campaign, term, content), redirect status (default 302; 301, 307, 308 allowed), `starts_at`, `expires_at`, destination after expiry, OpenGraph data (fetched) and OpenGraph overrides, OpenGraph passthrough on/off, health status and last check, source (`created`, `shortio-import`) and short.io link id, created and updated times.
- `template`: name, domain, default tags, default UTMs, slug pattern, default expiry rule, default OpenGraph passthrough.
- `click_daily`: link, date, clicks, source (`edge`, `shortio`). Plus a breakdown table: link, date (or a whole-period marker for imported data), dimension (country, referrer host, browser, OS, device class), value, clicks.
- `not_found_daily`: domain, path, date, hits, last referrer host.
- `api_token`: hashed token, account, name, created, last used, revoked.
- `change_log`: who changed which link, when, before and after. Supports bulk edits and lets a bad bulk change be traced (my call; it's cheap and bulk edits need it).

## Redirect Worker

Request handling, in order:

1. `/.well-known/api-catalog` returns a small RFC 9727 linkset pointing to the admin host's API, OpenAPI description and MCP server card, and `/.well-known/ai-catalog.json` returns an ARD capability manifest pointing to the same (see Agent discovery). Any other `/.well-known/*` path is a 404. Slugs can never start with a dot.
1. `/` redirects to the domain's root destination.
1. `/{slug}+` serves the preview page (see below). `/{slug}+qr` serves the link's QR code as SVG. (My call on these paths; `+` cannot appear in a slug.)
1. `/{slug}` looks up the link (KV, then D1 on a miss) with an exact, case-sensitive match. A trailing slash is ignored.
   - Before `starts_at`, or after `expires_at` with no destination after expiry: treat as unknown.
   - After `expires_at` with a destination after expiry: redirect there.
   - OpenGraph passthrough on, and the request comes from a link-preview bot (see below): serve the passthrough page.
   - Otherwise redirect with the link's status. The destination gets the link's UTM parameters and the request's query string merged in.
1. Unknown slug: record a not-found event and apply the domain's fallback.

Every click and not-found writes an Analytics Engine event after the response is sent: domain, slug, link id, outcome, country (from Cloudflare's request data), referrer host only, browser, OS and device class parsed from the user agent, and a bot flag. No IP address, no full user agent, no full referrer URL.

**OpenGraph passthrough.** When a link is created or its destination changes, the admin Worker fetches the destination and stores its title, description, image and site name. Each can be overridden per link. When passthrough is on for a link and the request comes from a known link-preview bot (Slack, Discord, Teams, LinkedIn, X, Facebook, iMessage and similar), the redirect Worker returns a 200 HTML page with those OpenGraph and Twitter Card tags, a canonical link to the destination, and a meta refresh. Search engine crawlers and humans always get the normal redirect, so this is never cloaking.

**Preview page** (`/{slug}+`). Human-readable HTML showing the destination, title, description, image, creation date and QR code, plus JSON-LD describing the link. With `Accept: application/json` it returns the same data as JSON. It works for any link, but links are not listed anywhere, so only someone holding the slug finds it.

## Admin Worker

Serves `links.andrewconnell.com`.

### Auth

- The Worker is its own OAuth 2.1 authorization server, using Cloudflare's `workers-oauth-provider`, with dynamic client registration so MCP clients connect without manual setup.
- Sign-in is delegated to **GitHub** and **Microsoft** (personal accounts and work accounts from any tenant, the same set the andrewconnell.com auth service supports).
- Only allow-listed identities may sign in. In v1 that is Andrew's.
- The CLI and scripts use API tokens issued through the API or MCP, sent as bearer tokens.

### Discovery documents

The same set the andrewconnell.com MCP server serves:

- `/.well-known/oauth-protected-resource` (OAuth protected resource metadata)
- `/.well-known/oauth-authorization-server` (authorization server metadata)
- `/.well-known/mcp/server-card.json`
- `/.well-known/api-catalog` (RFC 9727), pointing to the OpenAPI description
- the OpenAPI description of the REST API, generated from the route schemas

### Agent discovery

Two layers, both modeled on andrewconnell.com's existing setup (read the DNS agent discovery runbook, the DNS-AID design spec, and the `ai-catalog.json` template in the andrewconnell.com repo before building this):

- **HTTP:** the admin host serves `/.well-known/ai-catalog.json` (ARD capability manifest) alongside the documents above, with `Access-Control-Allow-Origin: *`. Shortlink domains serve their own small `ai-catalog.json` and `api-catalog` that point to the admin host.
- **DNS (DNS-AID):** each name gets the `_agents` records, in the same presentation syntax andrewconnell.com uses:

| Name | Type | Value |
|---|---|---|
| `_index._agents.links.andrewconnell.com` | SVCB | `1 links.andrewconnell.com. alpn="h2,h3" port=443` |
| `_mcp._agents.links.andrewconnell.com` | SVCB | `1 links.andrewconnell.com. alpn="h2,h3" port=443` |
| `_catalog._agents.links.andrewconnell.com` | TXT | `url=https://links.andrewconnell.com/.well-known/ai-catalog.json` |
| `_index._agents.<shortlink domain>` | SVCB | `1 links.andrewconnell.com. alpn="h2,h3" port=443` |
| `_mcp._agents.<shortlink domain>` | SVCB | `1 links.andrewconnell.com. alpn="h2,h3" port=443` |
| `_catalog._agents.<shortlink domain>` | TXT | `url=https://<shortlink domain>/.well-known/ai-catalog.json` |

- **DNSSEC** must be on for every zone involved, because scanners treat DNS-AID as unvalidated without it. `andrewconnell.com` already has it; the five shortlink zones need it enabled (dashboard toggle, one-time).
- **Who writes the records.** For a shortlink domain, the CLI's operator-run `domain attach` step creates them with the operator's token, along with attaching the hostname. The `links.andrewconnell.com` records live in the `andrewconnell.com` zone, which the DNS-as-code config in the andrewconnell.com repo declares, so they are added there as managed records through an andrewconnell.com PR (otherwise drift detection reports them as undeclared). When Zonekeeper manages the shortlink zones, it declares their `_agents` records too.
- **Order.** Publish a domain's records only after the documents they point to return 200, so they never advertise a 404 (the same rule the andrewconnell.com runbook follows).
- The CLI's verification includes a discovery check: records resolve over DNS-over-HTTPS, DNSSEC validates, and every URL they name returns 200.

### REST API

Hono with OpenAPI generated from zod schemas. Every operation the MCP server or CLI performs is an API call. Resource groups: domains, links (CRUD, search by text, tag, domain, health, expiry), tags, templates, stats (per link, per tag, per domain, over a date range, with breakdowns), not-found report, health report, bulk export, bulk apply (dry run and confirm), tokens.

### MCP server and MCP Apps

Built with Cloudflare's Agents SDK. Tools mirror the API and are designed for agents: clear names, small inputs, results that say what changed. At minimum:

- create a link from a template (template name + destination + variables such as `stem`), which is the call the andrewconnell.com social-kit skill will use;
- create, get, update and delete a link; search links;
- stats for a link, tag or domain; top links; not-found report; health report;
- simple bulk operations by filter (add or remove a tag, change a domain, set expiry), always through dry run and confirm;
- CSV export and CSV apply, with dry run and confirm;
- manage templates, domains and tokens.

MCP Apps (interactive UI inside the MCP client):

- link editor (create and edit, with OpenGraph preview);
- stats chart for a link, tag or domain, with breakdowns, marking the short.io cutover date on history that spans it;
- bulk change diff: every change, new link and error, with a confirm button; nothing is written before confirm;
- not-found report, with a one-click "create a link for this path".

### Domains

Adding a domain through the API or MCP writes its D1 row only. Attaching the hostname to the redirect Worker is an operator step, run with the CLI and a Cloudflare API token held by the operator, never stored in the admin Worker. An internet-facing OAuth server should not hold a token that can edit Workers and zones. Attaching a hostname must not require redeploying the redirect Worker. (My call.)

### Templates

A template supplies defaults at creation time; values passed explicitly win. The slug pattern supports variables (for example `{stem}-li`) and a random-slug option. Example: template `social-linkedin` on `aconn.me` with `utm_source=linkedin`, `utm_medium=social`, tag `social`, slug `{stem}-li`. Automatic slugs are random, URL-safe, and avoid confusable characters; custom slugs are validated against the slug rules in `core`.

### Bulk edit by CSV

1. Export the links you choose (by tag, domain or search) as CSV, one row per link with a stable id column.
1. Edit the CSV anywhere.
1. Send it back through MCP or the CLI. The server parses it, validates every row, and returns a dry-run diff: changed fields per link, new links (rows without an id), and errors. Nothing is written.
1. On confirm, the change applies in batches, writes `change_log` entries, and updates KV for each changed link.

A diff must be confirmed against the same data it was computed from. If a link changed in between, the apply refuses that row.

### Crons

- **Nightly roll-up:** query Analytics Engine for the previous day and write `click_daily`, the breakdowns and `not_found_daily`. It must be safe to re-run for a day.
- **Nightly health check:** request each link's destination, record status, and flag 404, 5xx, DNS failures and redirect loops. Spread across runs or a queue to stay within subrequest limits.
- **Expiry:** nothing is required for correctness (expiry is checked per request), but the health and stats views should show expired and scheduled links accurately.

## Telemetry

- **Product data** (clicks, not-founds): Analytics Engine plus D1 roll-ups, as above.
- **Operational data** (errors, traces, logs): both Workers export OpenTelemetry to a configured OTLP endpoint. Andrew's endpoint is Azure (Application Insights / Azure Monitor). A self-hoster sets their own or none. Workers Logs is on for both Workers.

## Migration from short.io

### Link import

- The CLI reads every link on the five domains through the short.io API (API key supplied by Andrew), and writes them through the REST API: slug with case preserved, destination, title, tags, UTM fields, redirect type, created date, expiry and destination after expiry, short.io link id.
- Import is idempotent, keyed by short.io link id, so it can be re-run right before each cutover to catch links created since.
- The raw short.io export (links and stats) is saved as JSON files as an archive, whatever else succeeds.

### Slug inventory (before the routing rules are fixed)

The first importer run is a read-only inventory of every slug on the five domains. It reports anything the routing rules in this document would misread: multi-segment paths (`vtns.io/a/b`), slugs containing `+`, a leading `.`, non-ASCII or percent-encoded characters, and slugs that differ only by a trailing slash. If any exist, the routing rules change before the redirect Worker is built. (My call.)

### Click history import

- **First task of the importer:** test the short.io statistics endpoints against one real link and confirm they return a daily series. Build the rest only once that's proven. If they don't, fall back to totals per link plus the archive, and tell Andrew.
- Write daily counts to `click_daily` with `source = shortio`, and whole-period breakdowns (country, referrer, browser, OS) to the breakdown table.
- There is no bulk click export, so the importer walks links one at a time and stays under short.io's rate limits (it has returned 403 rate-limit errors before). It must be resumable.
- Known limits: no individual click records; short.io's counting rules (bot filtering, repeat visits) won't match Slingshot's, so charts mark the cutover date; on short.io's Free plan detailed stats cover only a link's first 50,000 clicks.

### Cutover, per domain

1. Run the link import (and history import) for the domain.
1. Run the CLI's verification: for every imported slug, request it from short.io and from Slingshot (through a test hostname or the Worker's own URL) without following redirects, and compare status and `Location`. Any mismatch blocks cutover.
1. Point the domain at the redirect Worker (Workers custom domain or route; this replaces the record that points at short.io).
1. Re-run verification against the live domain.
1. Rollback: point the DNS record back at short.io.

Order: `aconn.me`; then `andrewconnell.social` and `aka.codedeploygo.live`; then `vtns.io` and `voitanos.social` after their zones move. Cancel short.io only after all five have run clean for a period Andrew chooses.

## Deployment and instance configuration

The public repo holds code and Wrangler configuration templates with no instance values. Andrew's instance deploys from the public repo's own GitHub Actions, with its instance values (D1 and KV ids, sign-in allow-list, OAuth app credentials, OTLP endpoint) in GitHub repo variables and secrets, the same pattern andrewconnell.com uses. A self-hoster does the same in their fork. Domains are data in D1, not configuration. (My call.)

## Consumers in andrewconnell.com

- The `article-social-posts` skill creates `aconn.me` links through the Short.io MCP today, using per-link UTMs, tags, titles and search by tag. It switches to Slingshot's MCP server and its templates (one call per platform). Follow-up issue in this repo.
- The andrewconnell.com DNS-as-code config's comments cite `aconn.me` links; they must keep working, which the import guarantees.
- Workers custom domains create their own DNS records, so v1 needs nothing from Zonekeeper. When Zonekeeper manages these zones, it must declare or ignore those records.

## Cost

- Slingshot: the Workers Paid plan ($5/month) covers the expected volume; KV, D1, Analytics Engine and Durable Objects usage should stay within its included amounts.
- short.io: Andrew pays $18/month today. Slingshot at $5/month is cheaper, before counting anything else the Workers Paid plan covers.

## Schedule

No deadline (no short.io renewal forcing a date). Cutover can wait until the v1 scope is built and tested; there is no need to split a minimum cutover release from the rest. The only ordering rule: a domain does not cut over until creating links through Slingshot works and the `article-social-posts` skill has switched, because after cutover new links can only be made in Slingshot.

## Follow-up issues

The spike's output. Each becomes an issue in the `slingshot` repo unless marked otherwise:

1. Create the `andrewconnell/slingshot` repo: MIT license, workspace, CI, README, and this design.
1. `core` and D1 schema.
1. Redirect Worker: lookup, KV read-through, not-found caching, expiry and scheduling, Analytics Engine events, preview, QR, passthrough, `api-catalog`.
1. Admin Worker: OAuth with GitHub and Microsoft, allow-list, API tokens, discovery documents.
1. REST API with OpenAPI.
1. MCP server tools.
1. MCP Apps: link editor, stats, bulk diff, not-found report.
1. Templates and slug generation.
1. Bulk edit by CSV.
1. Agent discovery: `ai-catalog.json` on both sides, `domain attach` writing DNS-AID records, discovery verification.
1. Crons: roll-up, health check.
1. OpenTelemetry export.
1. CLI: short.io link import and archive.
1. CLI: short.io history import (starting with the one-link test).
1. CLI: cutover verification.
1. Cutover `aconn.me`, then the other domains (one issue per batch).
1. In andrewconnell.com: switch `article-social-posts` to Slingshot.
1. In andrewconnell.com: declare `links.andrewconnell.com` and its `_agents` records in its DNS-as-code config.
1. In andrewconnell.com (operator): move `vtns.io` and `voitanos.social` into Andrew's personal Cloudflare account.
1. Zonekeeper: separate brainstorm and repo.

## Left to the builder

- Exact D1 schema, indexes and migrations.
- KV record shape and key format.
- The list of link-preview bot user agents, and how bots are flagged in click events.
- Query-string merge rules when the request and the link set the same parameter.
- Random slug length and alphabet.
- How the health check is spread across runs (batches or a queue).
- Test strategy, CI layout, and how the repo is released.
- Whether workers run on custom domains or routes.

## Calls I made (for Andrew to check)

- The `+` and `+qr` path suffixes for preview and QR codes.
- The `change_log` table.
- Diff-and-confirm for every bulk operation, not just CSV.
- Not-found results cached in the Cache API, never in KV.
- Assuming the Workers Paid plan in production.
- Link-preview bots get the passthrough page only when the link has passthrough on; search crawlers never do.
- A read-only slug inventory runs before the routing rules are fixed.
- Adding a domain writes D1 only; attaching the hostname (and writing its DNS-AID records) is an operator CLI step, so the admin Worker never holds a Cloudflare API token.
- The DNS-AID record set for shortlink domains points `_index` and `_mcp` at the admin host, since the redirect Worker hosts no MCP server.
- Andrew's instance deploys from the public repo's GitHub Actions, with instance values in repo variables and secrets.
