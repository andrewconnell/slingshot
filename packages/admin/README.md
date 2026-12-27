# @andrewconnell/slingshot-admin

The `slingshot-admin` Worker serves the REST API, the MCP server, OAuth sign-in, the discovery documents, and the scheduled jobs. It is its own OAuth 2.1 authorization server (one `OAuthProvider` from `@cloudflare/workers-oauth-provider`) and the only protected resource of that server. It never persists invocation logs, because its requests carry OAuth codes and tokens in query strings (ADR [0012](../../docs/adrs/0012-no-invocation-logs-on-either-worker.md)). The design is in ADR [0013](../../docs/adrs/0013-admin-sign-in-is-an-oauth-server-with-an-allow-list.md).

## What the Worker serves

Every request must use the configured admin origin (`https://<CLOUDFLARE_WORKER_ADMIN_HOSTNAME>`). A request for another scheme or host gets `421 Misdirected Request`. An unset or invalid hostname gets `500`.

| Path | What it is | Auth required |
| --- | --- | --- |
| `/authorize` | Consent page, then redirect to GitHub or Microsoft | no |
| `/oauth/token` | Token endpoint (authorization code and refresh) | no |
| `/oauth/register` | Dynamic client registration (DCR); CIMD client ids also work | no |
| `/oauth/callback/github` | GitHub sign-in callback; `404` when GitHub is not set up | no |
| `/oauth/callback/microsoft` | Microsoft sign-in callback; `404` when Microsoft is not set up | no |
| `/.well-known/oauth-authorization-server` | Authorization server metadata | no |
| `/.well-known/oauth-protected-resource` | Protected resource metadata | no |
| `/.well-known/mcp/server-card.json` | MCP server card | no |
| `/.well-known/api-catalog` | API catalog (RFC 9727) | no |
| `/.well-known/ai-catalog.json` | AI catalog (ARD) | no |
| `/.well-known/ard.json` | AI catalog (ARD), same document | no |
| `/openapi.json` | OpenAPI document for `/api` | no |
| `/api/*` | REST API | yes |
| `/mcp` | MCP server (streamable HTTP) | yes |

A protected path takes an OAuth access token or an API token as `Authorization: Bearer <token>`. Without one it answers `401` with a `WWW-Authenticate` header that points at the protected resource metadata. A request body that is not valid JSON gets `400 invalid_request`. `GET /api/me` shows which account a token belongs to and how it signed in (`oauth` or `api_token`). Its response, like every token response, is `Cache-Control: no-store`.

### Agent discovery

An agent that knows only the admin host finds the MCP server and the REST API in two ways. Over HTTP, `/.well-known/ai-catalog.json` and `/.well-known/ard.json` answer the same AI Catalog v0.9 document, built by core's `aiCatalog` from the configured hostname: one entry for the MCP server card and one for the OpenAPI description, with `Content-Type: application/json`, `Cache-Control: public, max-age=300` and CORS `*`. Every shortlink domain serves the same document (see [`packages/redirect/README.md`](../redirect/README.md)). The design is in ADR [0023](../../docs/adrs/0023-agent-discovery-documents-are-one-ai-catalog-built-in-core.md).

Over DNS, the admin host carries three DNS-AID records. For an admin host `links.example.com`:

| Name | Type | Value |
| --- | --- | --- |
| `_index._agents.links.example.com` | SVCB | `1 links.example.com. alpn="h2,h3" port=443` |
| `_mcp._agents.links.example.com` | SVCB | `1 links.example.com. alpn="h2,h3" port=443` |
| `_catalog._agents.links.example.com` | TXT | `url=https://links.example.com/.well-known/ai-catalog.json` |

Slingshot does not write these records. They live in the zone of the admin hostname, so its owner adds them, by hand in the Cloudflare dashboard or through DNS-as-code, after the documents they name answer `200`. Each shortlink domain gets its own three records from `slingshot domain attach` (see [`packages/cli/README.md`](../cli/README.md#agent-discovery-records) and ADR [0024](../../docs/adrs/0024-dns-aid-records-are-written-by-domain-attach-after-their-documents-answer-200.md)).

Turn on DNSSEC for the admin hostname's zone (Cloudflare dashboard, DNS > Settings), because agents treat DNS-AID records as unvalidated without it. Then check the records, DNSSEC and every URL they name:

```shell
slingshot verify --domain links.example.com --discovery --api-url https://links.example.com
```

## Sign in

MCP clients register with DCR or a CIMD client id, send the user to `/authorize`, and get an access token after the user signs in with one of:

1. GitHub
1. Microsoft: a personal account or a work or school account from any tenant

The consent page offers only the providers that have both a client id and a client secret set.

The consent page lists the client and the one scope it is granted, `admin`. There is a single permission level in v1: full access to the account.

An invalid authorization request (an unknown client, an unregistered redirect URI, an unsupported response type, a missing PKCE challenge, an unknown resource) gets a local `400` page. The Worker never redirects an error to the client's `redirect_uri`, even a registered one: registration is open, so anyone can register any redirect URI, and an automatic redirect would make the admin host an open redirector (RFC 9700 section 4.11.2). The Worker redirects to the client only after the user acts: when they choose Deny on the consent page, or when the provider reports the sign-in was cancelled or failed (`access_denied`).

### Allow-list

Only identities on the allow-list can sign in. It is the Worker secret `CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES`: entries separated by commas or whitespace, case-insensitive.

| Provider | Entry | Where the value comes from |
| --- | --- | --- |
| GitHub | `github:<numeric user id>` | the user id, not the login (logins can be renamed and reused) |
| Microsoft | `microsoft:<tid>/<oid>` | the tenant id and object id from the ID token (`oid` is immutable) |

```text
github:<numeric user id>,microsoft:<tid>/<oid>
```

Replace each `<...>` with a real value; never copy an example id into the secret. An empty list is valid and admits nobody. A malformed entry fails closed: nobody signs in, and the Worker answers `500` naming the setting, never its value.

To find your own identity key, sign in once. The refusal page shows the key of the identity that signed in, so copy it into the allow-list secret and deploy again.

### Removing an identity

Remove the entry from the secret and deploy. Then:

1. The identity's OAuth sessions end at their next API call or token refresh, and its grants are revoked.
1. API tokens do not end. They belong to the account, not to an identity, so they stay valid until revoked, including tokens the removed identity created. Revoke those with `DELETE /api/tokens/{id}`.

### Turning a provider off

With the other provider set up, delete both of this provider's repository secrets, `OAUTH_<PROVIDER>_CLIENT_ID` and `OAUTH_<PROVIDER>_CLIENT_SECRET`, with `gh secret delete <NAME>`, then deploy. Its old client secret stays on the Worker, unused, until you delete it in the Cloudflare dashboard (`slingshot-admin` > **Settings** > **Variables and Secrets**). Sessions already signed in through it continue until you [remove their allow-list entry](#removing-an-identity).

## API tokens

To use the CLI from your own computer, run `slingshot login` first (see [Sign in](../cli/README.md#sign-in) in the CLI README). API tokens are for scripts, CI and a CLI with no local browser. They are not gated by the allow-list: not when an identity is removed, and not when the allow-list is misconfigured (an invalid list refuses every sign-in and every OAuth session, but an API token still works). A token stays valid until it is revoked.

| Call | What it does |
| --- | --- |
| `POST /api/tokens` | Creates a token. The response carries the plaintext `token`, once. |
| `GET /api/tokens` | Lists the account's tokens, newest first, without the secret. |
| `DELETE /api/tokens/{id}` | Revokes a token. It answers `204`, also when the token was already revoked. |

Create, list and revoke with an existing token (an OAuth access token works too):

```shell
curl -X POST https://links.example.com/api/tokens \
  -H "Authorization: Bearer $SLINGSHOT_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"laptop cli"}'

curl https://links.example.com/api/tokens \
  -H "Authorization: Bearer $SLINGSHOT_API_TOKEN"

curl -X DELETE https://links.example.com/api/tokens/<id> \
  -H "Authorization: Bearer $SLINGSHOT_API_TOKEN"
```

A token is `slt_` plus 43 base64url characters (32 random bytes). Only its SHA-256 (lowercase hex) is stored, so the plaintext cannot be recovered: copy it when it is created. No slow hash is needed. A slow hash protects low-entropy passwords from offline guessing, and a 256-bit random token cannot be guessed whatever the hash speed. With a deterministic hash, the lookup can also use an index.

## MCP server

The MCP server is at `https://<admin host>/mcp`, over streamable HTTP. Its 32 tools call the same services as the REST API, in-process, and validate their input with the same zod schemas, so a tool and its REST operation answer the same way. It also serves four [MCP Apps](#mcp-apps) views as `ui://` resources. The design is in ADR [0019](../../docs/adrs/0019-the-mcp-server-is-a-stateless-agents-sdk-handler.md).

### Connect a client

`/mcp` takes the same credentials as `/api`:

1. An MCP client that supports OAuth gets a `401` with a `WWW-Authenticate` header that points at `/.well-known/oauth-protected-resource`. From there it finds the authorization server, registers with DCR or a CIMD client id, and sends the user through [Sign in](#sign-in). The allow-list applies.
1. Any other client sends an API token as `Authorization: Bearer <token>` (see [API tokens](#api-tokens)). The allow-list does not apply.

The server is stateless. Each request gets a fresh server, with no MCP session and no Durable Object. Clients send JSON-RPC with `POST`, and `GET /mcp` answers `405`, because there is no server-initiated stream. With no session, no tool asks the user a question mid-call: a confirm is always a second tool call. Clients that speak protocol `2025-11-25` or older are served the same way, one request at a time.

A request with an `Origin` header (a browser page) is refused with `403` unless the origin is on `localhost`, so the MCP Inspector works locally and a web page on another site cannot call the server. Non-browser clients send no `Origin`. Every `/mcp` response is `Cache-Control: no-store`, because a `create_token` result carries a plaintext token.

### Tools

The Kind column is the tool's annotations: read-only is `readOnlyHint: true`, writes is `readOnlyHint: false` with `destructiveHint: false`, and destructive is `readOnlyHint: false` with `destructiveHint: true`, which a client may ask the user to approve. `bulk_dry_run` and `csv_dry_run` are read-only: they store a plan but write no link. A tool with a view in the [MCP Apps](#mcp-apps) table also opens that view in a host that supports MCP Apps.

| Tool | What it does | REST operation | Kind |
| --- | --- | --- | --- |
| `whoami` | Shows the account and how the caller signed in (`oauth` or `api_token`) | `GET /api/me` | read-only |
| `create_link` | Creates a link. Takes the `POST /api/links` body without `source`, `shortioId` and `createdAt` | `POST /api/links` | writes |
| `create_link_from_template` | Creates a link from a template: `template`, `destination`, and optional `variables`, `slug`, `title`. Always fetches OpenGraph | `POST /api/links` with `template` | writes |
| `get_link` | Returns one link by `id` or by `shortUrl` (exactly one). A short URL is read the way the redirect Worker reads it: the host's case does not matter, a trailing slash is ignored, and the slug's case is kept | `GET /api/links/{id}`; by short URL, `GET /api/links?domain=<host>&slug=<slug>` | read-only |
| `update_link` | Changes a link by `id`. Returns the link and `changed`, the names of the fields that changed | `PATCH /api/links/{id}` | destructive |
| `delete_link` | Deletes a link by `id`, with its click history | `DELETE /api/links/{id}` | destructive |
| `search_links` | Searches links with the [search](#search) filters, `limit` (1 to 200, default 50) and `cursor` | `GET /api/links` | read-only |
| `list_tags` | Lists the tags with their link counts | `GET /api/tags` | read-only |
| `delete_tag` | Deletes a tag that no link has | `DELETE /api/tags/{name}` | destructive |
| `list_templates` | Lists the templates, optionally of one `domain` | `GET /api/templates` | read-only |
| `get_template` | Returns one template by `name` | `GET /api/templates/{name}` | read-only |
| `create_template` | Creates a template | `POST /api/templates` | writes |
| `update_template` | Changes a template. `name` picks it and `newName` renames it | `PATCH /api/templates/{name}` | destructive |
| `delete_template` | Deletes a template that is no domain's default | `DELETE /api/templates/{name}` | destructive |
| `list_domains` | Lists the domains | `GET /api/domains` | read-only |
| `get_domain` | Returns one domain by `hostname` | `GET /api/domains/{hostname}` | read-only |
| `create_domain` | Adds a domain. Attaching the hostname to the redirect Worker is a separate CLI step | `POST /api/domains` | writes |
| `update_domain` | Changes a domain's `rootDestination`, `fallback` or `defaultTemplate` | `PATCH /api/domains/{hostname}` | destructive |
| `delete_domain` | Deletes a domain without links | `DELETE /api/domains/{hostname}` | destructive |
| `list_tokens` | Lists the account's API tokens, without their secrets | `GET /api/tokens` | read-only |
| `create_token` | Creates an API token. The plaintext is in the result once, and so becomes part of the conversation | `POST /api/tokens` | writes |
| `revoke_token` | Revokes an API token by `id`. Revoking a revoked token succeeds; an unknown id is `not_found` | `DELETE /api/tokens/{id}` | destructive |
| `get_stats` | Click statistics of one link, tag or domain (see [Stats and reports](#stats-and-reports)) | `GET /api/stats` | read-only |
| `top_links` | The links with the most clicks in a range | `GET /api/stats/top-links` | read-only |
| `not_found_report` | The paths that answered not found in a range | `GET /api/reports/not-found` | read-only |
| `health_report` | Health and schedule counts and the links with a problem | `GET /api/reports/health` | read-only |
| `bulk_dry_run` | Plans one change to every link a filter matches and stores the plan. Writes no link | `POST /api/bulk/dry-run` | read-only |
| `bulk_confirm` | Applies a stored plan, from `bulk_dry_run` or `csv_dry_run`, by `planId` and `digest` | `POST /api/bulk/{planId}/apply` | destructive |
| `csv_export` | Exports the links the [search](#search) filters match (at most 1000) as CSV. Returns `{ csv, rows }` (see [Bulk edit by CSV](#bulk-edit-by-csv)) | `GET /api/bulk/export` | read-only |
| `csv_dry_run` | Plans an edited CSV (`{ csv }`) and stores the plan. Writes no link | `POST /api/bulk/csv/dry-run` | read-only |
| `open_link_editor` | Opens the link editor: an existing link by `id`, or a new link with an optional `destination` and `domain`. Returns `{ link, prefill, domains }` | `GET /api/links/{id}` plus `GET /api/domains` | read-only |
| `preview_open_graph` | App-only (`visibility: ["app"]`): the link editor's preview. A `destination`'s OpenGraph card and an `image` (the given one, else the card's) as a data URL. Stores nothing | `GET /api/og-preview` | read-only |

Tool inputs take JSON numbers, not strings. An unknown key or a value the schema refuses gets an `isError` result whose text starts with `Input validation error:`, and the tool does not run.

### Tool results

A tool that succeeds returns:

1. A text block with a one-line summary, for example `Created https://go.example.net/my-post-li → https://www.example.com/posts/my-post`.
1. A text block with the data as JSON, for clients that ignore structured content.
1. `structuredContent`: the same data as an object, the shape of the matching REST response (`{ link }`, `{ links, nextCursor }`, the `Stats` object, and so on, as `/openapi.json` publishes them).

`preview_open_graph` leaves out the JSON text block, so its image is not sent twice.

A refusal returns `isError: true`, a text block `<code>: <message>` and `structuredContent: { "error": { "code", "message" } }`, with the same codes and messages as the REST API (see [Error codes](#error-codes)). Any other failure returns `internal_error: Something went wrong.` and logs only the tool name and the error name, never the input or the error message.

### MCP Apps

A host that supports MCP Apps (SEP-1865, protocol `2026-01-26`) shows a view in a sandboxed iframe with the result of the tool that opens it. The design is in ADR [0021](../../docs/adrs/0021-mcp-apps-are-self-contained-views-served-by-the-admin-worker.md).

| View | Resource | Opened by | What it shows and calls |
| --- | --- | --- | --- |
| Link editor | `ui://slingshot/link-editor.html` | `open_link_editor` | A form for a new or an existing link, with a preview of its OpenGraph card. Saves with `create_link` or `update_link`, previews with `preview_open_graph` |
| Stats chart | `ui://slingshot/stats.html` | `get_stats` | Clicks per day, short.io stacked under edge, a dashed line at each [cutover](#stats-and-reports) inside the range, and the top values per dimension. A new range calls `get_stats` again |
| Bulk diff | `ui://slingshot/bulk-diff.html` | `bulk_dry_run`, `csv_dry_run`, `bulk_confirm` | Every change, new link and refused row of a plan, and an **Apply to N links** button that calls `bulk_confirm`. Nothing is written before the click |
| Not-found report | `ui://slingshot/not-found.html` | `not_found_report` | The paths that answered not found. **Create link** opens a form with the path as the slug; **Save** calls `create_link` |

`get_link`, `create_link` and `update_link` open no view, so an agent's own lookups do not pop up editors. A host without MCP Apps gets the same tools and the same text results: every tool keeps its summary and JSON text. The server offers the view-opening tools to every client, because a stateless server does not see the client's capabilities after `initialize`.

The resources carry `_meta.ui.prefersBorder: true` and no `csp`, so the host applies the spec's default policy: inline script and style only, `data:` images only, and no network connections. The views make no network request of their own. They read the tool result that opened them and call tools through the host, which runs each call with the caller's own credentials. That is why the editor's OpenGraph image comes from `preview_open_graph` as a `data:` URL. Every value from a tool result is shown as escaped text: not-found paths and referrer hosts come from scanners, titles and OpenGraph values from third-party pages.

Some hosts' iframe sandboxes block form submission, so a view runs a form's action on the click of its submit button, not on the `submit` event.

- **Link editor.** A new link is saved without `template`, so the domain's default template applies, as with `POST /api/links`. Redirect status and passthrough start at **Default** and are sent only when you pick a value. An edit sends `update_link` with only the fields you changed, and no `updated_at` guard: another writer's change to a field you did not touch is kept.
- **Bulk diff.** A confirm can take about two minutes (up to 100 links, 25 of them fetching OpenGraph data), so the view waits up to 180 s. If it gives up, or the confirm fails with `internal_error` or a JSON-RPC error, the view says some changes may have been applied, warns that CSV rows that create a link with an empty slug are not protected from a second create, and shows no Confirm button. Run the dry run again to see what changed.
- **Not-found report.** **Create link** is two steps, not the one click the design asked for, because a link needs a destination. A path is offered only when it is a valid slug after one leading `/` is removed, with its case kept; any other path shows "Not a valid slug". Paths may come with or without the leading `/`. The redirect Worker records the URL path without it, case kept, at most 256 characters, and the [nightly roll-up](#scheduled-jobs) writes `not_found_daily.path` in that same form.

#### Developing the views

Each view is framework-free browser TypeScript in `packages/admin/apps/<view>/`: `main.ts` (one `startView` call), `model.ts` (state and narrowing of tool results) and `view.ts` (rendering and actions). `apps/shared/` holds the bridge to the host (`bridge.ts`), the escaping `html` tag (`html.ts`), the mount and event delegation (`mount.ts`), narrowing helpers (`narrow.ts`) and `style.css`.

```shell
npm run apps:build -w packages/admin    # bundle the views into src/mcp/apps/views.gen.ts
cd packages/admin
npx vitest run -c vitest.apps.config.mts [filter]   # view tests in happy-dom
npx tsc --noEmit -p tsconfig.apps.json              # type-check the views
```

`apps:build` bundles each view with esbuild and inlines it with `style.css` into one HTML document, all written to `src/mcp/apps/views.gen.ts`. The file is gitignored; never commit it. The admin `typecheck`, `test` and `test:coverage` scripts run `apps:build` first, and `wrangler.toml` runs it as its `[build]` command, which Wrangler runs on `wrangler types`, `wrangler dev` and `wrangler deploy` (watching `apps/`). In a fresh clone, run one of these before a bare `tsc` can find the module. The view tests cover `apps/` at 100% with istanbul, and any `fetch` or XHR in them throws.

To add a view, create `apps/<name>/main.ts` (lowercase letters, digits and dashes), add the name to `ViewName` and `VIEWS` in `src/mcp/apps/views.ts`, and give the tool that opens it `_meta: appToolMeta('<name>')`. The rules for views are in `.claude/rules/WORKERS.md`, section "MCP App views".

### Bulk changes

A bulk change is always a dry run, then a confirm (ADR [0020](../../docs/adrs/0020-bulk-changes-are-stored-dry-run-plans.md)):

1. `bulk_dry_run` (`POST /api/bulk/dry-run`) takes a `filter` and an `operation`. The filter is the [search](#search) filters without `limit` and `cursor`, and it needs at least one key. The operation is one of `{ "kind": "addTag", "tag" }`, `{ "kind": "removeTag", "tag" }`, `{ "kind": "moveDomain", "domain" }` or `{ "kind": "setExpiry", "expiresAt" }` (an ISO date, or `null` to clear).
1. Show the result to the user: `changes` (each link's `field`, `before` and `after`), the `unchanged` count, and `errors`, the links the change would be refused for. Nothing in the links has been written.
1. `bulk_confirm` (`POST /api/bulk/{planId}/apply` with `{ "digest": "..." }`) with the dry run's `planId` and `digest`, within 15 minutes.

```shell
curl -X POST https://links.example.com/api/bulk/dry-run \
  -H "Authorization: Bearer $SLINGSHOT_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"filter":{"domain":"go.example.net","tag":"social"},"operation":{"kind":"addTag","tag":"2026"}}'

curl -X POST https://links.example.com/api/bulk/<planId>/apply \
  -H "Authorization: Bearer $SLINGSHOT_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"digest":"<digest>"}'
```

The dry run refuses before it stores anything when the filter is empty (`filter_required`), more than 100 links match (`too_many_links`), or a `moveDomain` names a domain not in the account (`unknown_domain`). Narrow the filter and run it again: a confirm runs in one Worker invocation, and 100 links keep it inside the per-invocation D1 and KV limits.

A link the change cannot apply to is in `errors`, never in the plan:

| Code | When |
| --- | --- |
| `too_many_tags` | `addTag` would give the link a 21st tag |
| `slug_taken` | `moveDomain`: the target domain already has the slug, or an earlier link of the same plan moves the same slug there |
| `destination_loops` | `moveDomain`: the destination or expired destination would be the link's own new short URL |
| `invalid_schedule` | `setExpiry`: the expiry is not after `startsAt`, or `null` while the link has an `expiredDestination` |

A filter that matches nothing stores an empty plan; confirming it applies nothing.

The confirm checks the plan, then claims it once:

| Status | Code | When |
| --- | --- | --- |
| `404` | `not_found` | No such plan in the account, including a plan a later dry run has pruned |
| `400` | `digest_mismatch` | The digest is not the one the dry run returned |
| `409` | `plan_applied` | The plan was already confirmed |
| `409` | `plan_expired` | The 15 minutes have passed. Run the dry run again |

It then applies each change in plan order, through the same write path as `PATCH /api/links/{id}`, and only if the link's `updatedAt` is still the one the dry run read. The result lists `applied` and `refused` links. A link edited since the dry run is refused as `changed`, a deleted one as `gone`, and any other refusal keeps the write's own code (for example `slug_taken` when another link took the slug in between). Refused links are left as they are, and the rest apply. Each applied change's `change_log` row has `batch_id` set to the plan id. Each row's `shortUrl` is the one the dry run showed, so after a `moveDomain` it is the old short URL; use `linkId` to find the link. A [CSV plan](#bulk-edit-by-csv)'s rows also carry `row`, and a refused new link has `linkId: null` (and `shortUrl: null` when its slug was to be random), so a client must accept `null` in both fields.

Each dry run that stores a plan first deletes the account's plans whose 15 minutes have passed, confirmed or not. A refused dry run (`filter_required`, `too_many_links`, `unknown_domain`) stores nothing and prunes nothing. Confirming an old plan can therefore answer `404 not_found` instead of `409 plan_expired` or `409 plan_applied`.

If a confirm fails partway with `500`, the changes applied before the failure stay applied and the plan stays claimed. Find them with `change_log.batch_id = <planId>`, then run a new dry run for the rest.

### Bulk edit by CSV

Edit many links in a spreadsheet: export them, edit the file, dry-run it, and confirm the plan. The confirm is the same `bulk_confirm` (`POST /api/bulk/{planId}/apply`) as above, so a CSV plan is single-use, expires after 15 minutes, and refuses a link changed after the dry run. The design is in ADR [0022](../../docs/adrs/0022-csv-bulk-edit-format-and-apply.md). From a terminal, `slingshot csv` runs the same three steps (see [`packages/cli/README.md`](../cli/README.md#edit-links-as-csv)).

1. Export with `csv_export` or `GET /api/bulk/export`. The [search](#search) filters (without `limit` and `cursor`) narrow it; without one it exports every link. At most 1000 links, newest first; more answers `400 too_many_links`. The REST answer is a file (`text/csv; charset=utf-8`, `slingshot-links.csv`); the tool returns `{ csv, rows }`.
1. Edit values, and add rows with an empty `id` for new links. Keep the `id` and `updated_at` columns as exported. You may delete rows and columns you do not change: a missing column is never changed, and a missing row leaves its link alone. CSV never deletes a link.
1. Dry-run the whole text with `csv_dry_run` or `POST /api/bulk/csv/dry-run` (`{ "csv": "..." }`). Nothing is written. The result has `planId`, `digest`, `expiresAt`, `operation` (`{ "kind": "csv" }`), `rows` (data rows read), `unchanged`, and:
   - `changes`: one entry per changed field, with `row`, `linkId`, `shortUrl`, `field` (the column) and `before` and `after` as CSV cells (`null` for empty).
   - `creates`: one entry per new link, with `row`, `shortUrl` (`null` when the slug is to be random) and `fields`, the non-empty cells read.
   - `errors`: one entry per refused cell or row, with `row`, `linkId` (`null` for a new link), `column` (`null` for a check across rows), `code` and `message`, sorted by row.
1. Check the diff, then confirm with `bulk_confirm` (`POST /api/bulk/{planId}/apply` with `{ "digest": "..." }`) within 15 minutes.

```shell
curl -o links.csv "https://links.example.com/api/bulk/export?domain=go.example.net" \
  -H "Authorization: Bearer $SLINGSHOT_API_TOKEN"

jq -Rs '{csv: .}' links.csv | curl -X POST https://links.example.com/api/bulk/csv/dry-run \
  -H "Authorization: Bearer $SLINGSHOT_API_TOKEN" \
  -H "Content-Type: application/json" \
  --data-binary @-

curl -X POST https://links.example.com/api/bulk/<planId>/apply \
  -H "Authorization: Bearer $SLINGSHOT_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"digest":"<digest>"}'
```

#### Columns

The export has these 24 columns, in this order. A row's values are checked by the same rules as a REST body, and compared with the link's in export form: URLs as their `href`, dates as ISO, tags as a sorted set, and everything else exactly, slug case included.

| Column | Holds | On import |
| --- | --- | --- |
| `id` | The link id | The key. Empty means a new link |
| `short_url` | `shortUrl` | Read-only, ignored |
| `domain`, `slug`, `destination` | As the API | Required on an existing link. A changed `domain` or `slug` moves the link |
| `title` | `title` | Empty is `null` |
| `status` | `301`, `302`, `307` or `308` | Required on an existing link |
| `tags` | The tags, sorted, joined by `\|`. A `\|` or `\` inside a tag is escaped with `\` | Empty is no tags. Each tag is trimmed, and empty parts are dropped |
| `utm_source`, `utm_medium`, `utm_campaign`, `utm_term`, `utm_content` | `utm.*` | Empty is `null` |
| `starts_at`, `expires_at` | ISO 8601 in UTC, as the API returns it | Empty is `null`. Needs an offset |
| `expired_destination` | URL | Empty is `null` |
| `og_passthrough` | `true` or `false` | Required on an existing link. Case-insensitive, so `TRUE` works |
| `og_title_override`, `og_description_override`, `og_image_override`, `og_site_name_override` | `ogOverrides.*` | Empty is `null` |
| `source`, `created_at` | As the API | Read-only, ignored |
| `updated_at` | As the API | Read-only. The stale guard (below) |

A row without an `id` creates a link. It needs `domain` and `destination`; every other empty cell takes the API's default, and an empty `slug` gets a random slug at confirm. A new link takes no template, not even the domain's default, so the diff shows exactly what is created. Its OpenGraph data is fetched at confirm, and its `source` is `created`. A changed `destination` on an existing link refetches OpenGraph data at confirm, as `PATCH` does.

Keep the `updated_at` column. A row whose `updated_at` differs from the link's is refused as `stale`, so an edit someone made after your export is never overwritten. Without the column, or with an empty cell, the row has no such guard: a change made after the export shows in the diff as your row's value replacing theirs, and confirming applies it. Changes made after the dry run are always refused at confirm.

#### Format

- UTF-8, comma-separated, RFC 4180. The export starts with a byte order mark (Excel needs it to read UTF-8) and ends every row with CRLF. Import accepts CRLF or LF and one leading byte order mark.
- A cell is quoted when it holds `,`, `"`, a line break, or leading or trailing whitespace; `"` inside is doubled. A quoted cell may span lines.
- Formula guard: the export puts one `'` before a cell that starts with `=`, `+`, `-`, `@`, a tab, a carriage return or `'`, so a spreadsheet shows it as text and never runs it. Import removes one leading `'` from every cell, so values round-trip.
- The first row is the header, with exact lowercase column names from the table. `id` is required. An unknown or repeated column, a syntax error, or a row whose field count differs from the header's is `400 invalid_csv`, and nothing is stored. A row whose cells are all empty is skipped.
- `row` numbers are spreadsheet rows: the header is row 1, every row counts once (blank ones too), and a quoted cell that spans lines is one row.

#### Spreadsheets

- **Excel.** Save as **CSV UTF-8 (Comma delimited)**. Another encoding turns non-ASCII characters into U+FFFD (`�`), which the dry run shows as changes.
- **Values a spreadsheet rewrites.** Excel turns numeric- and date-looking values into numbers and dates, for example the slug `007` into `7`. The dry run shows this as a `slug` change, not an error: check every slug change before you confirm. A date rewritten as `12/13/2026` in `starts_at` or `expires_at` is a row error that names the column. A rewritten `updated_at` makes the row `stale`: export again and keep that column as text.
- **Google Sheets** may strip a leading `'` when it imports a file, so a value that really starts with `'` can lose it. The dry run shows it as a change.

#### Limits

| Limit | Value | Refusal | Why |
| --- | --- | --- | --- |
| CSV text | 1,048,576 characters (`CSV_MAX_CHARS`) | `400 invalid_request`; for the tool, an input validation error | Stays under the MCP SDK's 4 MiB request body limit |
| Data rows | 1,000 (`CSV_MAX_ROWS`) | `400 too_many_rows` | The dry run reads every row's link in one D1 query |
| Rows that change or create a link | 100 (`BULK_MAX_LINKS`) | `400 too_many_changes` | A confirm runs in one invocation: up to 6 D1 queries and 8 KV operations per change and 7 D1 queries and 2 KV operations per new link, under the 1,000-per-invocation limits |
| Rows that create a link or change a destination | 25 (`CSV_MAX_FETCHES`) | `400 too_many_fetches` | Each one fetches OpenGraph data for up to 5 s, so 25 keep a confirm near two minutes |
| Links in one export | 1,000 (`CSV_EXPORT_MAX_LINKS`) | `400 too_many_links` | Matches the dry run's row limit |

A refused file stores nothing; split it and dry-run each part. The 100 and 25 limits count rows that passed their own cell checks, before the domain, slug, loop and schedule checks, so a file near a limit can be refused although some of its rows would have been errors.

#### Row errors

A refused row never enters the plan; the other rows do.

| Code | Column | When |
| --- | --- | --- |
| `invalid_value` | the cell's | The value breaks the REST rule for that field, for example a reformatted date or a malformed URL, or the `id` is not a link id. The message starts with the column |
| `missing_value` | the cell's | A required cell is empty: `domain`, `slug`, `destination`, `status` or `og_passthrough` on an existing link, `domain` or `destination` on a new one |
| `duplicate_id` | `id` | An earlier row has the same `id` |
| `not_found` | `id` | The `id` is not a link of this account |
| `stale` | `updated_at` | The link changed after the export, or a spreadsheet rewrote the cell. Export again |
| `unknown_domain` | `null` | The `domain` is not one of the account's |
| `slug_taken` | `null` | The slug is already a link on that domain, or an earlier row of the file takes it. Swapping two links' slugs takes two applies |
| `destination_loops` | `null` | The destination or expired destination would be the link's own short URL |
| `invalid_schedule` | `null` | `expires_at` is not after `starts_at`, or `expired_destination` is set without `expires_at` |

#### Confirming a CSV plan

The plan checks are the [bulk confirm](#bulk-changes)'s (`404 not_found`, `400 digest_mismatch`, `409 plan_applied`, `409 plan_expired`). Then each row applies in row order:

- A change applies only if the link's `updatedAt` is still the one the dry run read. A link edited since is refused as `changed`, a deleted one as `gone`.
- A new link is created through the same write path as `POST /api/links`, with the plan id in its `change_log` row. A refusal keeps the write's own code, for example `slug_taken` when another writer took the slug after the dry run, or `unknown_domain` when the domain was deleted.
- `applied` and `refused` rows carry `row`. A refused new link has `linkId: null`, and `shortUrl: null` when its slug was to be random. An applied new link has its new id and short URL.

A confirm can take about two minutes. The CLI waits 180 s, and so does the bulk diff view. When the client stops waiting, some rows may have been applied. To see what it did, look for `change_log.batch_id = <planId>`, or dry-run the same file again: a row whose change applied now shows as `stale` (its link changed after the export; without the `updated_at` column it shows as unchanged), and a new link with an explicit slug now shows as `slug_taken`. A new link with an empty slug has no such guard and shows as new again, so remove those rows from the CSV before you confirm a new plan.

## REST API

Every route is under `/api`, takes a token as described above, and answers `Cache-Control: no-store`. `/openapi.json` publishes the full contract, built from the same zod schemas that validate requests. Request bodies are JSON objects: an unknown key, a wrong type or a value out of range gets `400 invalid_request`. Every query is scoped to the token's account. Another account's domain, template, tag or link answers `404`, or `400 unknown_*` when a body names it.

| Method | Path | What it does |
| --- | --- | --- |
| `GET` | `/api/domains` | Lists the account's domains, by hostname |
| `POST` | `/api/domains` | Creates a domain (`hostname`, `rootDestination`, `fallback`) |
| `GET` | `/api/domains/{hostname}` | Returns one domain |
| `PATCH` | `/api/domains/{hostname}` | Changes `rootDestination`, `fallback` or `defaultTemplate`. The hostname is fixed |
| `DELETE` | `/api/domains/{hostname}` | Deletes a domain without links, with its templates |
| `GET` | `/api/templates` | Lists the account's templates, by name (`?domain=` filters) |
| `POST` | `/api/templates` | Creates a template (`name`, `domain`, `tags`, `utm`, `slugPattern`, `defaultExpiry`, `ogPassthrough`) |
| `GET` | `/api/templates/{name}` | Returns one template |
| `PATCH` | `/api/templates/{name}` | Changes a template, including its name. The domain is fixed |
| `DELETE` | `/api/templates/{name}` | Deletes a template that is no domain's default |
| `GET` | `/api/tags` | Lists the account's tags with their link counts, by name |
| `DELETE` | `/api/tags/{name}` | Deletes a tag that no link has |
| `GET` | `/api/links` | Searches links, newest first, one page at a time |
| `POST` | `/api/links` | Creates a link and writes it to KV |
| `GET` | `/api/links/{id}` | Returns one link |
| `PATCH` | `/api/links/{id}` | Changes a link. An absent key keeps its value, `null` clears it, `tags` replaces the list, `utm` and `ogOverrides` merge per key |
| `DELETE` | `/api/links/{id}` | Deletes a link and removes it from KV. Its click history goes with it, imported short.io history included |
| `PUT` | `/api/links/{id}/history` | Replaces an imported link's short.io click history: `source: "shortio"`, optional `daily` (`date`, `clicks`, at most 10000) and `breakdowns` (`dimension`, `value`, `clicks`, at most 2000). Without `daily` the stored daily counts stay as they are; `daily: []` removes them. Only a link with `source: "shortio-import"`. Edge rows are never touched, and no `change_log` row or KV write is made |
| `GET` | `/api/stats` | Clicks of one `link`, `tag` or `domain` over a range (see [Stats and reports](#stats-and-reports)) |
| `GET` | `/api/stats/top-links` | The links with the most clicks in a range (`from`, `to`, `domain`, `tag`, `limit`) |
| `GET` | `/api/reports/not-found` | The paths that answered not found in a range (`from`, `to`, `domain`, `limit`) |
| `GET` | `/api/reports/health` | Health and schedule counts, and the links with a problem (`domain`, `tag`, `limit`) |
| `POST` | `/api/bulk/dry-run` | Plans one change to every link a `filter` matches and stores the plan for 15 minutes. Writes no link (see [Bulk changes](#bulk-changes)) |
| `GET` | `/api/bulk/export` | The links the search filters match (at most 1000, newest first) as a CSV file (see [Bulk edit by CSV](#bulk-edit-by-csv)) |
| `POST` | `/api/bulk/csv/dry-run` | Plans an edited CSV (`{ "csv": "..." }`) and stores the plan for 15 minutes. Writes no link |
| `POST` | `/api/bulk/{planId}/apply` | Applies a stored plan, from either dry run, once, given its `digest` |
| `GET` | `/api/og-preview` | A `destination`'s OpenGraph card and an `image` as a data URL, for a preview. Stores nothing (see [OpenGraph](#opengraph)) |

A domain hostname accepts Unicode and is stored as lowercase punycode with no trailing dot. A domain is a D1 row only: the API never attaches the hostname to a Worker (ADR [0011](../../docs/adrs/0011-shortlink-hostnames-are-custom-domains-outside-wrangler-config.md)). Links are addressed by id, because a slug repeats across domains. Slugs are case-sensitive: `Ab` and `ab` are two links. For the short.io importer, `POST /api/links` with `source: "shortio-import"` also takes `shortioId` and `createdAt`. An import takes no defaults from the domain's `defaultTemplate`, so an imported link keeps the expiry, UTM parameters, tags and passthrough it had on short.io. A template the import names in `template` still applies.

### Error codes

Every error is `{ "error": { "code": "...", "message": "..." } }`.

| Status | Code | When |
| --- | --- | --- |
| `400` | `invalid_request` | The body, query or path does not match the schema, a hostname is not a DNS name, an edit sends no field, `shortioId` or `createdAt` comes without `source: "shortio-import"`, template tags plus link tags exceed 20, a CSV dry run's text is longer than 1,048,576 characters, or an OpenGraph preview names neither a `destination` nor an `image` |
| `400` | `invalid_cursor` | The search `cursor` is not one the API returned |
| `400` | `invalid_slug` | A slug, or a template's expanded slug pattern, is not a valid slug |
| `400` | `invalid_schedule` | `expiresAt` is not after `startsAt`, `expiredDestination` has no `expiresAt`, or a template's `defaultExpiry` passes the year 9999 |
| `400` | `domain_required` | A new link names neither a domain nor a template |
| `400` | `unknown_domain` | The named domain is not in the account, or it was deleted during the request |
| `400` | `unknown_template` | The named template is not in the account (or, for `defaultTemplate`, not on that domain) |
| `400` | `template_domain_mismatch` | The link names a domain and a template on another domain |
| `400` | `missing_variable` | The template's slug pattern needs a variable the request does not send |
| `400` | `destination_loops` | The destination or expired destination is the link's own short URL, or a domain's `rootDestination` or fallback `url` is on the domain itself |
| `400` | `admin_hostname` | The domain is the admin Worker's own hostname |
| `400` | `invalid_range` | A stats or not-found range has `from` after `to`, or covers more than 3660 days |
| `400` | `filter_required` | A bulk dry run names no filter |
| `400` | `too_many_links` | More than 100 links match a bulk dry run's filter, or more than 1000 match a CSV export's |
| `400` | `invalid_csv` | A CSV dry run's text has a syntax error, no header, a header without `id`, an unknown or repeated column, or a row whose field count differs from the header's |
| `400` | `too_many_rows` | A CSV dry run has more than 1000 data rows |
| `400` | `too_many_changes` | More than 100 rows of a CSV dry run change or create a link |
| `400` | `too_many_fetches` | More than 25 rows of a CSV dry run create a link or change a destination, each of which fetches OpenGraph data |
| `400` | `digest_mismatch` | A bulk confirm's digest is not the one its dry run returned |
| `404` | `not_found` | No such domain, template, tag, link, token or bulk plan in the account, or no such API route |
| `409` | `slug_taken` | The slug is already a link on that domain |
| `409` | `not_imported` | The link is not a `source: "shortio-import"` link, so it takes no short.io history |
| `409` | `shortio_id_taken` | A link with that short.io id exists |
| `409` | `conflict` | The link changed between the read and the write of an edit or delete. Fetch it and try again |
| `409` | `domain_exists` | The hostname is already a domain |
| `409` | `domain_in_use` | The domain still has links |
| `409` | `template_exists` | The template name is taken in the account |
| `409` | `template_in_use` | The template is a domain's default |
| `409` | `tag_in_use` | A link still has the tag |
| `409` | `plan_applied` | The bulk plan was already confirmed |
| `409` | `plan_expired` | The bulk plan's 15 minutes have passed. Run the dry run again |

### Templates

A template holds defaults for new links on one domain. A link takes them when it names the template (`template`), or from its domain's `defaultTemplate` when the request has no `template` key. `template: null` opts out of the domain default. A `source: "shortio-import"` create never takes the domain default.

1. An explicit value wins, including an explicit `null`, which clears the template's value.
1. `utm` merges per key. `ogPassthrough` and `expiresAt` take the template's value only when the request omits the key.
1. `tags` are the union of the template's tags and the request's, at most 20.
1. `defaultExpiry` is an ISO 8601 duration (`P[nY][nM][nW][nD][T[nH][nM]]`, not zero). `expiresAt` counts from `startsAt`, else from the time of the request. Adding months clamps to the month's last day.
1. The slug is the explicit `slug`, else the template's `slugPattern` filled from `variables`, else 7 random characters. A taken explicit or patterned slug answers `409 slug_taken`. It is never changed silently.

A `slugPattern` is slug characters plus `{name}` variables. This template gives every LinkedIn post the slug `<stem>-li`, tagged `social`:

```shell
curl -X POST https://links.example.com/api/templates \
  -H "Authorization: Bearer $SLINGSHOT_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"linkedin","domain":"go.example.net","slugPattern":"{stem}-li","tags":["social"],"utm":{"source":"linkedin"}}'

curl -X POST https://links.example.com/api/links \
  -H "Authorization: Bearer $SLINGSHOT_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"template":"linkedin","destination":"https://www.example.com/posts/my-post","variables":{"stem":"my-post"}}'
```

The second call creates `https://go.example.net/my-post-li`. Variables the pattern does not use are ignored, so one `variables` object can serve every template.

### OpenGraph

The API fetches the destination's OpenGraph data before it writes the link:

| Request | `openGraph` | Fetch |
| --- | --- | --- |
| `POST /api/links` | `fetch` (default) | Always |
| `POST /api/links` | `skip` | Never |
| `PATCH /api/links/{id}` | `auto` (default) | When the destination changes |
| `PATCH /api/links/{id}` | `refresh` | Always |
| `PATCH /api/links/{id}` | `skip` | Never. A changed destination clears the fetched values |

A failed fetch never fails the write. For a new destination the fetched values are stored empty. A failed `refresh` of an unchanged destination keeps the stored values. `ogOverrides` are stored apart from the fetched values and win in the KV record.

| Limit | Value |
| --- | --- |
| Total time | 5 s |
| Redirects | 5, followed one at a time, each hop checked again |
| Body read | 256 KiB |
| Content types | `text/html`, `application/xhtml+xml`, decoded as UTF-8 |
| Values kept | `og:*`, else `twitter:*`, else `<title>` and `<meta name="description">` |

The fetcher checks the URL again before every hop and refuses:

- schemes other than `http` and `https`, credentials in the URL, and ports other than 80 and 443
- IP addresses, single-label names, and names with a numeric last label or an empty label
- `localhost`, and names under `.localhost`, `.local`, `.internal`, `.home.arpa`, `.invalid` or `.onion`
- names with an embedded IPv4 address (`127.0.0.1.nip.io`, `10-0-0-1.sslip.io`)

The Worker also sets `global_fetch_strictly_public`. The policy is in ADR [0015](../../docs/adrs/0015-outbound-opengraph-fetching-policy.md).

`GET /api/og-preview` (`preview_open_graph`, the link editor's preview) takes a `destination`, an `image` URL, or both, and stores nothing. With a `destination` it fetches the page as above and returns `og` (the parsed values) and `failure`. It then fetches the `image`, or else the card's image, and returns it as `image` (`url`, the final URL after redirects, and `dataUrl`) with `imageFailure`. A failed fetch is a `200` with `failure` or `imageFailure` set: `blocked_url`, `timeout`, `network`, `status` or `too_many_redirects`, and also `not_html` for the page and `not_image` or `too_large` for the image.

| Image limit | Value |
| --- | --- |
| Total time | 5 s, after the page's own 5 s, so a preview takes up to 10 s |
| Redirects and host checks | As the page fetch |
| Size | 512 KiB (`OG_IMAGE_MAX_BYTES`). A larger `Content-Length` is refused before the read, and the read stops at the limit |
| Types | `image/png`, `image/jpeg`, `image/gif`, `image/webp`, and the first bytes must match the `Content-Type`. SVG is refused |
| Returned as | A `data:<type>;base64,` URL, never stored |

### Write path

Every link change runs in this order (ADR [0014](../../docs/adrs/0014-admin-writes-go-through-services-with-kv-write-through-and-reconcile.md)):

1. One D1 `batch()` with the link, its tags and a `change_log` row (`before` and `after` as API `Link` objects). A create inserts the link, then the `change_log` row, then the tags. An edit or delete writes the `change_log` row first, and only if the link's `updated_at` did not change since the read. The link and tag statements run only if that row exists. Otherwise nothing is written and the API answers `409 conflict`.
1. An awaited KV write of the new record (or a delete), before the response. A failed KV write is retried once after 1.1 s.
1. After an edit or delete, a reconcile about 10 s later (in `waitUntil`) writes KV again from D1, for the old and the new key. It undoes a redirect Worker write-back of the old row that landed after step 2.

Domain changes write KV and reconcile the same way, without `change_log`. A link `PATCH` that changes nothing writes nothing. A domain or template `PATCH` always writes: it sets `updated_at`, and a domain `PATCH` also writes KV and schedules the reconcile.

If the KV write still fails, the change is committed and the API answers success. It logs `slingshot: kv sync failed` with the link or domain id. A new link is then served from D1 once the redirect Worker's cached not-found expires (at most 120 s). A failed edit or delete is repaired by the reconcile. If that also fails, the old record stays until its 14-day TTL or the next save.

### Stored values

| Value | Stored and returned as |
| --- | --- |
| URLs (`destination`, `expiredDestination`, `rootDestination`, fallback `url`, override `image`) | `new URL(x).href`, at most 2048 characters. Control characters and surrounding spaces are refused |
| Dates (`startsAt`, `expiresAt`, `expiresBefore`, `createdAt`, `updatedAt`) | UTC with milliseconds (`2026-12-12T09:30:00.000Z`). Input needs an offset, and the UTC year must be 0000 to 9999 |
| Hostnames | Lowercase punycode, no trailing dot |
| Slugs and tags | As sent. Case is never changed |

A destination with non-ASCII characters is returned percent-encoded.

### Search

`GET /api/links` filters combine with AND:

| Parameter | Matches |
| --- | --- |
| `q` | A substring of the slug, destination, title or fetched OpenGraph title. Case-insensitive for ASCII letters only. Destinations match in their stored `href` form |
| `tag` | Links with this tag (exact) |
| `domain` | Links on this domain |
| `slug` | This slug, exact and case-sensitive |
| `health` | This health status, or `unchecked` for none |
| `schedule` | `active`, `scheduled` or `expired` (`startsAt` inclusive, `expiresAt` exclusive) |
| `expiresBefore` | Links that expire before this date |
| `shortioId` | The link imported with this short.io id |
| `limit` | Page size, 1 to 200 (default 50) |
| `cursor` | The `nextCursor` of the previous page |

Pages are keyset-paged by `(createdAt, id)`, newest first. `nextCursor` is `null` on the last page. A cursor stays valid while links are added. Treat it as opaque.

### Stats and reports

Stats and reports read only the D1 roll-up tables: `click_daily`, `click_breakdown`, `not_found_daily`, and the health columns of `link`. They never query Analytics Engine. Where each comes from:

| Data | Written by |
| --- | --- |
| `shortio` rows of `click_daily` and `click_breakdown` | The short.io import (`PUT /api/links/{id}/history`) |
| `edge` rows of `click_daily` and `click_breakdown` | The nightly roll-up from Analytics Engine, for each complete UTC day (see [Scheduled jobs](#scheduled-jobs)). A day's edge clicks appear after the 02:30 UTC run that follows it, so today's edge count is 0 |
| `not_found_daily` | The nightly roll-up |
| `link` health columns | The hourly health check. A changed destination resets them to unchecked |

A range is `from` and `to` as `YYYY-MM-DD`, inclusive UTC days. Without them it is the last 30 days, ending on today's UTC date. `from` after `to`, or a range longer than 3660 days, answers `400 invalid_range`.

`GET /api/stats` (`get_stats`) needs exactly one of `link` (an id), `tag` or `domain`; none or more than one answers `400 invalid_request`, and an unknown one `404 not_found`. The response has:

| Field | What it holds |
| --- | --- |
| `subject` | The link (`id`, `shortUrl`), tag (`name`) or domain (`hostname`) |
| `totals` | `clicks`, `edge` and `shortio` over the range |
| `daily` | Only the days with clicks, oldest first, each split into `edge` and `shortio`, so a chart shows where short.io history stops and edge clicks start |
| `cutovers` | The short.io cutover of each domain in scope that has short.io history: `domain` and `date`, ordered by date, then domain. Empty until edge clicks are recorded |
| `breakdowns` | The dated breakdown rows in the range, both sources summed: the top 20 values per dimension by clicks, ties by value |
| `importedBreakdowns` | The short.io whole-period breakdowns. They have no date, so they are never added to a range |

Each breakdown object has every dimension key (`country`, `referrer_host`, `browser`, `os`, `device_class`), with an empty list when there is no data.

`cutovers` is derived, never stored. For each domain that has a link in scope with `shortio` clicks, it is the domain's first edge day: the earliest day with `edge` clicks over all of that domain's links and all time, not only the range or the links in scope. The redirect Worker records no events for a domain before its DNS moves (verification traffic records none), so the first edge day is when the domain moved. The `get_stats` summary names each one, and the stats chart draws a line at each date inside its range. Because it is derived from current links:

- It can move later when the link with the domain's earliest edge clicks is deleted, since its clicks go with it.
- A domain drops out when its only link with short.io history is deleted.
- It is empty until the nightly roll-up has written the domain's first `edge` rows.

Stats count the account's current links and current tag membership. A deleted link's clicks are deleted with it, so they leave its domain's and tags' stats too. A tag's stats cover the links that have the tag now, for the whole range, and none of the links that had it before.

`GET /api/stats/top-links` (`top_links`) lists the links with clicks in the range, most clicks first (ties by id), with `id`, `shortUrl`, `title`, `destination` and `clicks`. Links with no clicks are left out. `domain` and `tag` narrow it (unknown → `404`), and `limit` is 1 to 100 (default 10).

`GET /api/reports/not-found` (`not_found_report`) lists the paths that answered not found, per domain and path, over the range: `hits` summed, `lastSeen` (the latest day with hits) and `lastReferrerHost` (that day's referrer host). A `path` is the URL path without its leading `/`, case kept, as the redirect Worker records it; rows written with a leading `/` are reported as they are stored, and the [not-found view](#mcp-apps) accepts both. Days with 0 hits are left out. The list is ordered by hits, most first, then by hostname and path. `domain` narrows it (unknown → `404`), and `limit` is 1 to 200 (default 50).

`GET /api/reports/health` (`health_report`) covers the account's links, narrowed by `domain` and `tag` (unknown → `404`):

| Field | What it holds |
| --- | --- |
| `total`, `checked`, `unchecked` | Link counts. A link is unchecked while its health status is `null` |
| `byStatus` | Every health status set on a link, with its link count, by status |
| `schedule` | `active`, `scheduled` and `expired` counts, by the same rules as the search `schedule` filter |
| `problems` | Up to `limit` (1 to 200, default 50) links whose status is set and is not `ok`, newest check first, each with `id`, `shortUrl`, `destination` and `health` (`status`, `httpStatus`, `checkedAt`) |

`ok` is the status the [health check](#health-check) writes for a healthy link (`HEALTHY_STATUS` in `src/reports/service.ts`). Any other status is a problem.

## Scheduled jobs

The Worker's `scheduled` handler runs two cron triggers, both in UTC, from `[triggers]` in `wrangler.toml`. `src/jobs/scheduled.ts` maps each expression to its jobs.

| Cron | When | Jobs, in order |
| --- | --- | --- |
| `15 * * * *` | Every hour at :15 | [Health check](#health-check) |
| `30 2 * * *` | Every day at 02:30 | [Roll-up](#roll-up), then [plan prune](#plan-prune) |

Every job of a cron runs, even when an earlier one fails. The jobs scan every account. They need Workers Paid: a health batch can make up to 600 subrequests, over the Free plan's 50 per invocation.

### Roll-up

The roll-up reads the redirect Worker's events back from Analytics Engine through its SQL API, with the analytics token (ADR [0025](../../docs/adrs/0025-the-admin-worker-holds-an-analytics-read-token.md)), and writes D1 rows per UTC day (ADR [0026](../../docs/adrs/0026-the-nightly-roll-up-replaces-each-day-from-analytics-engine.md)):

| Table | What a row counts |
| --- | --- |
| `click_daily` (`source = 'edge'`) | Clicks per link. A click is an event with a link, outcome `redirect` or `expired`, and bot class `human`. Passthrough pages and preview, search and other bots are not clicks |
| `click_breakdown` (`source = 'edge'`) | The same clicks per `country`, `referrer_host`, `browser`, `os` and `device_class` value, with the day as `period`. Empty values are skipped, so a dimension can sum to less than the day's clicks |
| `not_found_daily` | Requests for an unknown path, per domain and path, from any client, bots included, with the referrer host of the day's latest one. A scheduled link, or an expired link without an expired destination, is not listed: its slug is taken |

Counts are `SUM(_sample_interval)`, so sampled events count as what they stand for. Rows for a link or hostname that no longer exists are dropped.

Each night it rolls up the 3 complete UTC days before the run, oldest first. Each day is replaced whole: one D1 batch deletes the day's `edge` and not-found rows and inserts the new ones, so a re-run never adds to a count, and late events are picked up by the next two runs. All of a day's queries run before the batch, so a failure writes nothing for that day. The roll-up never touches the `shortio` rows of the import.

A day fails, and writes nothing, when Analytics Engine answers with an error, a timeout or an unreadable body, or when one query returns more than 10,000 rows (`too_many_rows`). The roll-up refuses today, a future day and a day more than 80 days back (`out_of_range`), because Analytics Engine keeps about 3 months and an empty answer would wipe real rows.

To re-run a day, wait for the next nightly run: each day is rolled up again on the three nights after it. A day older than that is not rolled up again automatically, and there is no operation to roll up a chosen day on demand.

### Health check

Each hourly run probes up to 100 links (`HEALTH_BATCH_SIZE`) that are due: never checked, or last checked 20 hours ago or more (`HEALTH_RECHECK_MS`), never-checked links first, then the oldest check. Expired links are skipped; scheduled ones are checked. That is 2,400 checks a day. Up to 2,000 links (100 an hour × the 20-hour recheck), each link is checked every 20 hours; beyond that, checks go round-robin and the gap grows to about one hour per 100 links: 24 hours at 2,400 links, and longer beyond. The design is in ADR [0027](../../docs/adrs/0027-link-health-is-checked-hourly-in-batches.md).

A probe is a `GET` that follows redirects by hand under the [OpenGraph](#opengraph) fetch rules: at most 5 redirects, every hop's URL checked first, no cookies, the same User-Agent, every body cancelled unread. Six probes run at once, and one 10 s timer covers a link's whole chain.

| Status | Meaning | `httpStatus` |
| --- | --- | --- |
| `ok` | The final answer is 200 to 399 | The status |
| `not_found` | 404 or 410 | The status |
| `denied` | 401, 403 or 429. Often bot protection: the page may work in a browser | The status |
| `client_error` | Any other 4xx | The status |
| `server_error` | 5xx, except 530 | The status |
| `dns_error` | 530, or the request failed with what looks like a DNS error | 530, or `null` |
| `redirect_loop` | A URL repeats in the chain | The last redirect's |
| `too_many_redirects` | More than 5 redirects | The last redirect's |
| `bad_redirect` | A redirect with no `Location`, or one that does not parse | The redirect's |
| `blocked_url` | A hop's URL breaks the fetch rules, for example a private host | `null` |
| `timeout` | No final answer within 10 s | `null` |
| `unreachable` | Any other failed request, or a status outside 200 to 599 | `null`, or the status |

A result is written only if the link's destination is still the one probed. The check writes only the three health columns: no `updatedAt` change, no `change_log` row and no KV write, so a check never makes a CSV row `stale`. A changed destination resets the health to unchecked, and the next run checks it.

### Plan prune

After the roll-up, the nightly run deletes every account's bulk plans whose 15 minutes have passed, confirmed or not, with the same rule a dry run uses for its own account (ADR [0020](../../docs/adrs/0020-bulk-changes-are-stored-dry-run-plans.md)).

### Job logs

The jobs log fixed messages with days, counts, job names and failure codes only, never a URL, path, SQL text, token or error message:

| Log | Fields |
| --- | --- |
| `slingshot: rollup done` | `day`, `clicks`, `breakdowns`, `notFound` (rows written) |
| `slingshot: rollup failed` | `day`, `reason`: `not_configured`, `network`, `timeout`, `status`, `malformed`, `too_many_rows`, `out_of_range` or `error` |
| `slingshot: health check done` | `checked`, `problems` |
| `slingshot: plans pruned` | `plans` |
| `slingshot: job failed` | `job`: `health`, `rollup` or `prune-plans` |
| `slingshot: unknown cron` | none |

A failed job logs `slingshot: job failed`, the other jobs of the cron still run, and then the invocation throws `slingshot: scheduled job failed`, so the cron event ends in an exception. `not_configured` means the account id or the analytics token is missing or malformed. With a [logs destination](#deploy-your-instance) set, these lines are exported over OpenTelemetry.

## Auth seam for contributors

| Piece | Where | What it does |
| --- | --- | --- |
| `AuthProps` | `src/auth/props.ts` | The shape in `ctx.props`: `via: 'oauth'` (`accountId`, `identityId`, `identityKey`) or `via: 'api_token'` (`accountId`, `tokenId`). `parseAuthProps(x)` validates it and returns `null` for anything else. |
| `guardApi(handler)` | `src/auth/guard.ts` | Wraps every `apiHandlers` entry. Rejects props that do not parse, and re-checks the allow-list for OAuth callers. |
| `GRANTED_SCOPES` | `src/auth/scopes.ts` | The one scope list (`admin`), read-only. The provider advertises and requires it, consent and sign-in grant it, and the OpenAPI security requirement names it. Copy it (`[...GRANTED_SCOPES]`) where a mutable `string[]` is needed. |
| `requireAuth`, `c.var.auth` | `src/api/app.ts` | Hono middleware that exposes the validated `AuthProps` to routes. |
| `register<Resource>Routes(app)` | `src/api/*.ts` | One module per REST resource. It defines routes with `createRoute` (paths relative to `/api`), reads `c.var.auth.accountId`, and is called from `createApiApp()`. |
| `apiHandlers['/mcp']` | `src/provider.ts` | `guardApi(mcpHandler)`. Keep the wrapper: without it the allow-list re-check is skipped silently. `mcpHandler` (`src/mcp/handler.ts`) builds the caller's `ServiceContext` and hands it to every tool registrar; `getMcpAuthContext().props` also works inside a tool. |
| `ToolRegistrar`, `MCP_REGISTRARS` | `src/mcp/server.ts` | One registrar per tool module. Add a module's registrar to `MCP_REGISTRARS`, before `registerAppResources`, and build results with `toolResult` and `runTool` from `src/mcp/result.ts`. |
| `appToolMeta(view, visibility?)`, `registerAppResources` | `src/mcp/apps/views.ts` | `appToolMeta` is the `_meta` that makes a tool open an [MCP Apps](#mcp-apps) view; `['app']` hides the tool from the model. `registerAppResources` serves every view in `VIEWS` as a `ui://` resource from the generated `views.gen.ts`. |

Scope every query by `accountId` from the props, never by anything in the request. Import `z` from `@hono/zod-openapi` so there is one zod copy. Return errors with `apiError()` from `src/http.ts`. The allow-list check is `isAllowed()` in `src/config.ts`; nothing else parses the list.

MCP tools and CSV apply (issue [#7](https://github.com/andrewconnell/slingshot/issues/7)) call the services in `src/{links,domains,templates,tags}/` in-process. A service trusts its input to be the output of the zod schema its REST route validates with: `CreateLinkBody` and `UpdateLinkBody` in `src/links/schemas.ts`, `CreateDomainBody` and `UpdateDomainBody` in `src/domains/schemas.ts`, and `CreateTemplateBody` and `UpdateTemplateBody` in `src/templates/schemas.ts`. Parse every input through that schema before the call, so URLs are stored as `href`, dates in UTC and tags trimmed. A key whose value is `undefined` means "not given", the same as an absent key. `null` clears a value.

The test helpers are in `test/helpers/`:

| Helper | What it does |
| --- | --- |
| `signInWithGitHub(id)` | Runs the whole sign-in against a mocked GitHub and returns an access token (`signInWithMicrosoft` does the same for Microsoft) |
| `createApiToken(db, accountId, name, now)` | Creates an API token in `src/tokens/store.ts` and returns the plaintext once |
| `mockFetch(routes)` | Mocks outbound `fetch`; an unmocked request throws, so tests never reach the network |
| `captureLogs()` | Records every `console.*` call, to assert that no token, code or secret was logged |
| `newAccount()` | Creates an account with one API token, in `test/helpers/api.ts`, so each test owns its data |
| `callApi(token, method, path, body?, envOverride?)` | Sends one request to `/api<path>` through the whole Worker and waits for its `waitUntil` work, such as the KV reconcile. `envOverride` replaces bindings, for example a failing `LINKS` |
| `racingDb(race)` | A `DB` whose first `batch()` runs `race` first, to test a change that lands between a service's read and its write |
| `freshHost()` | A hostname no other test uses (`<8 hex>.example.net`) |
| `seedLinks(accountId, domain, n, opts?)` | Inserts `n` links (slugs `seed0` to `seed<n-1>`, optional `tags`) in one D1 batch, for tests that need many matching rows |
| `mcpPost(token, message, options?)` | Sends one JSON-RPC message to `/mcp` through the whole Worker, reads the JSON or SSE reply, then waits for its `waitUntil` work |
| `callTool(token, name, args?, envOverride?)` | Calls one tool and returns `isError`, `structured`, the `text` blocks, and `rpcError` when the reply is a JSON-RPC error |
| `listTools(token)` | Returns the server's tool list, with input schemas, annotations and `_meta` |
| `listResources(token)`, `readResource(token, uri)` | Return the server's resource list, and one resource's contents |
| `callApiText(token, path)` | Like `callApi` for a response that is not JSON, such as the CSV export: returns the body as text, byte order mark kept |
| `collectingCtx(accountId)` | A `ServiceContext` for a service-level test that collects the `waitUntil` work; await its `settle()` before the test ends |
| `seedDaily(linkId, rows)`, `seedBreakdown(linkId, rows)` | Insert `click_daily` and `click_breakdown` rows directly, in `test/helpers/clicks.ts`. They stand in for the short.io import and the nightly roll-up |
| `seedNotFound(domainId, rows)` | Inserts `not_found_daily` rows directly |
| `setHealth(linkId, status, httpStatus, checkedAt)` | Sets a link's health columns directly, standing in for the health check |
| `mockAnalytics(answer, extra?)` | Mocks the Analytics Engine SQL API for the test account id (`TEST_ACCOUNT_ID`), in `test/helpers/analytics.ts`: `answer(sql)` returns the rows, or a `Response` as is. Returns the SQL `queries` and the `calls`. `extra` adds other `mockFetch` routes |
| `answerDay(day, rows)` | An `answer` for `mockAnalytics` that gives each roll-up query of `day` its `clicks`, `breakdowns` or `notFound` rows, and `[]` to any other query |
| `test/setup-kv-timing.ts` | Setup file that stubs `kvTiming.sleep`, so no test waits for the 1.1 s KV retry or the 10 s reconcile |

`test/no-network.ts` installs `mockFetch({})` before every test, so any outbound `fetch` a test does not mock throws.

## Deploy your instance

The Worker holds no Cloudflare API token that can change anything. Its only token is `CLOUDFLARE_WORKER_ADMIN_ANALYTICS_TOKEN`, limited to Account Analytics Read, which the nightly [roll-up](#roll-up) uses to read Analytics Engine (ADR [0025](../../docs/adrs/0025-the-admin-worker-holds-an-analytics-read-token.md)). The deploy token, `CLOUDFLARE_API_TOKEN`, exists only as a GitHub secret that the deploy workflows use.

1. Create the Cloudflare resources, in the dashboard or with `wrangler d1 create` and `wrangler kv namespace create` run by you: one D1 database, one KV namespace for links (`LINKS`), and one for OAuth state (`OAUTH_KV`).
1. Register a sign-in app with GitHub, Microsoft or both. One provider is enough.
    1. GitHub: create a GitHub OAuth app with the callback URL `https://<admin host>/oauth/callback/github`, and generate a client secret.
    1. Microsoft: create a Microsoft Entra app registration. Supported account types: any organizational directory and personal Microsoft accounts. Web redirect URI: `https://<admin host>/oauth/callback/microsoft`. Add a client secret.
1. Create the analytics token. In the Cloudflare dashboard, go to **My Profile** > **API Tokens** > **Create Token** > **Create Custom Token**. Add one permission, **Account** > **Account Analytics** > **Read**, and under **Account Resources** include only the instance account. Add no other permission: the token is stored in an internet-facing Worker. To rotate it, create a new token, update the secret and deploy again.
1. Optional: create an OpenTelemetry logs destination, to export both Workers' logs to your own collector. In the Cloudflare dashboard, go to **Observability** > **Destinations** and add a destination of type **Logs** with your collector's OTLP logs endpoint and its auth header. Azure Monitor cannot be the destination directly, because its OTLP ingestion accepts only expiring Microsoft Entra tokens and a destination's headers are fixed; relay through an OpenTelemetry Collector as described in [Export logs to Azure Monitor / Application Insights](../../docs/log-export-azure-monitor.md). Its name goes in `CLOUDFLARE_OBSERVABILITY_LOGS_DESTINATION` in the next step; leave that secret unset to export nothing.

    Only application logs are exported: the Workers' `console.*` lines, never invocation logs or traces (ADR [0012](../../docs/adrs/0012-no-invocation-logs-on-either-worker.md)). A failed scheduled job shows as its `slingshot: job failed` line (see [Job logs](#job-logs)). Whether uncaught exceptions are exported is not confirmed yet. If a deploy fails on the destination with an authorization error, add the Workers Observability permission to the deploy token. Persisted logs count toward Workers Observability usage from 2026-12-01.

1. Set every instance value as a GitHub secret with `gh secret set <NAME>`:

    | Secret | Value |
    | --- | --- |
    | `CLOUDFLARE_ACCOUNT_ID` | The Cloudflare account id |
    | `CLOUDFLARE_API_TOKEN` | The deploy token (Edit Cloudflare Workers template, plus D1 Edit) |
    | `CLOUDFLARE_D1_DATABASE_ID` | The D1 database id |
    | `CLOUDFLARE_KV_LINKS_NAMESPACE_ID` | The `LINKS` namespace id |
    | `CLOUDFLARE_KV_OAUTH_NAMESPACE_ID` | The `OAUTH_KV` namespace id |
    | `CLOUDFLARE_WORKER_ADMIN_HOSTNAME` | The admin hostname, lowercase (for example `links.example.com`) |
    | `CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES` | The allow-list. For the first deploy use the placeholder below |
    | `CLOUDFLARE_WORKER_ADMIN_ANALYTICS_TOKEN` | The analytics token (Account Analytics Read only) |
    | `CLOUDFLARE_OBSERVABILITY_LOGS_DESTINATION` | Optional. The name of the logs destination. Unset turns log export off |
    | `OAUTH_GITHUB_CLIENT_ID` | GitHub sign-in only: the OAuth app's client id |
    | `OAUTH_GITHUB_CLIENT_SECRET` | GitHub sign-in only: the OAuth app's client secret |
    | `OAUTH_MICROSOFT_CLIENT_ID` | Microsoft sign-in only: the Entra app's application (client) id |
    | `OAUTH_MICROSOFT_CLIENT_SECRET` | Microsoft sign-in only: the Entra app's client secret value |

    Set both `OAUTH_*` secrets of each provider you registered, and leave the other provider's unset. The deploy fails when neither provider has both, or when a provider has only one of the two.

    Enter each value at the prompt of `gh secret set <NAME>`, or pipe it from stdin. Never pass it with `--body`, which puts it in your shell history and process list.

    Every instance value is a secret, not a variable: a public log prints variable values in plain text in the step headers and masks secrets as `***` (`docs/ci-naming-conventions.md` R6).
1. Set the feature switch, the only variable:

    ```shell
    gh variable set CI_DEPLOY_ENABLED --body true
    ```

1. Run the `deploy-slingshot-admin.yml` workflow (`Deploy slingshot-admin`). It applies the D1 migrations, then deploys the Worker.
1. In the Cloudflare dashboard, attach the admin hostname to `slingshot-admin` as a Workers Custom Domain. The deploy never attaches domains.
1. Rate-limit the public endpoints. In the Cloudflare dashboard, open the zone of the admin hostname, go to **Security** > **Security rules**, and create a rate limiting rule. Rate limiting rules are available on every plan (the Free plan includes one). Match the admin hostname and these paths:

    | Path | Methods | Why |
    | --- | --- | --- |
    | `/oauth/register` | `POST` | Each call stores a client record in `OAUTH_KV` for 90 days |
    | `/authorize` | `GET`, `POST` | Each consent page and each answer writes to `OAUTH_KV` |
    | `/oauth/token` | `POST` | Each code exchange and refresh writes to `OAUTH_KV` |
    | `/oauth/callback/github`, `/oauth/callback/microsoft` | `GET` | Each callback consumes its state and stores the grant in `OAUTH_KV` |

    Use this expression, with your admin hostname:

    ```text
    http.host eq "<admin host>" and http.request.uri.path in {"/oauth/register" "/authorize" "/oauth/token" "/oauth/callback/github" "/oauth/callback/microsoft"}
    ```

    With one provider, keep both callback paths: the unused one is harmless.

    Count by IP and choose **Block**. Suggested thresholds:

    | Plan | Requests | Period | Block for |
    | --- | --- | --- | --- |
    | Free | 10 | 10 seconds | 10 seconds (the only period and duration the Free plan offers) |
    | Pro and above | 20 | 1 minute | 10 minutes |

    One person signing in sends about 5 of these requests (register, consent page, consent answer, callback, token exchange), spread over the time the person takes to click and sign in, so the limits do not get in the way. Raise them if several clients sign in at once from the same IP.

    These endpoints need no sign-in, so without a limit anyone who finds the hostname can script them, and every call writes to KV. On the Workers Free plan, the account has 1,000 KV writes a day, shared with `LINKS`: a flood of these calls locks out sign-in, token refresh and link changes until the daily limit resets. On Workers Paid, KV writes over the included amount are billed. The rule limits the rate per IP; it does not cap the daily total, so it slows abuse rather than prevents it. A Workers rate-limiting binding in the Worker itself is a possible follow-up.

1. Sign in once from an MCP client. The Worker answers with the 403 "Sign-in refused" page, which shows your own identity key. Put that key in `CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES` and deploy again.

The allow-list secret is set with the other secrets, before you know your key, and it must not be empty, because the deploy's settings check fails on an empty value. Use this placeholder for the first deploy, whichever provider you use. It parses, but Entra never issues a nil tenant or object id, so the Worker denies everyone:

```text
microsoft:00000000-0000-0000-0000-000000000000/00000000-0000-0000-0000-000000000000
```

Do not use a real-looking entry such as `github:1`: that is a real GitHub account, and it could sign in. A malformed entry makes sign-in answer `500` without showing your key, so copy the placeholder exactly.

The deploy workflow fills the D1 and KV ids, and the logs destination when it is set, into `wrangler.toml` at deploy time, uploads the allow-list, the analytics token and each configured provider's client secret as Worker secrets, and passes the account id, the hostname and the client ids as plain Worker vars. See [`docs/build-code-release.md`](../../docs/build-code-release.md) for the release gate and the runbook.
