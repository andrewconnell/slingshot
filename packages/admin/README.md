# @andrewconnell/slingshot-admin

The `slingshot-admin` Worker serves the REST API, the MCP server, OAuth sign-in, the discovery documents, and the scheduled jobs. It is its own OAuth 2.1 authorization server (one `OAuthProvider` from `@cloudflare/workers-oauth-provider`) and the only protected resource of that server. It never persists invocation logs, because its requests carry OAuth codes and tokens in query strings (ADR [0012](../../docs/adrs/0012-no-invocation-logs-on-either-worker.md)). The design is in ADR [0013](../../docs/adrs/0013-admin-sign-in-is-an-oauth-server-with-an-allow-list.md).

## What the Worker serves

Every request must use the configured admin origin (`https://<CLOUDFLARE_WORKER_ADMIN_HOSTNAME>`). A request for another scheme or host gets `421 Misdirected Request`. An unset or invalid hostname gets `500`.

| Path | What it is | Auth required |
| --- | --- | --- |
| `/authorize` | Consent page, then redirect to GitHub or Microsoft | no |
| `/oauth/token` | Token endpoint (authorization code and refresh) | no |
| `/oauth/register` | Dynamic client registration (DCR); CIMD client ids also work | no |
| `/oauth/callback/github` | GitHub sign-in callback | no |
| `/oauth/callback/microsoft` | Microsoft sign-in callback | no |
| `/.well-known/oauth-authorization-server` | Authorization server metadata | no |
| `/.well-known/oauth-protected-resource` | Protected resource metadata | no |
| `/.well-known/mcp/server-card.json` | MCP server card | no |
| `/.well-known/api-catalog` | API catalog (RFC 9727) | no |
| `/openapi.json` | OpenAPI document for `/api` | no |
| `/api/*` | REST API | yes |
| `/mcp` | MCP server (answers `501` until issue [#6](https://github.com/andrewconnell/slingshot/issues/6)) | yes |

A protected path takes an OAuth access token or an API token as `Authorization: Bearer <token>`. Without one it answers `401` with a `WWW-Authenticate` header that points at the protected resource metadata. A request body that is not valid JSON gets `400 invalid_request`. `GET /api/me` shows which account a token belongs to and how it signed in (`oauth` or `api_token`). Its response, like every token response, is `Cache-Control: no-store`.

## Sign in

MCP clients register with DCR or a CIMD client id, send the user to `/authorize`, and get an access token after the user signs in with one of:

1. GitHub
1. Microsoft: a personal account or a work or school account from any tenant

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

## API tokens

API tokens are for the CLI and scripts. They are not gated by the allow-list: not when an identity is removed, and not when the allow-list is misconfigured (an invalid list refuses every sign-in and every OAuth session, but an API token still works). A token stays valid until it is revoked.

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

A domain hostname accepts Unicode and is stored as lowercase punycode with no trailing dot. A domain is a D1 row only: the API never attaches the hostname to a Worker (ADR [0011](../../docs/adrs/0011-shortlink-hostnames-are-custom-domains-outside-wrangler-config.md)). Links are addressed by id, because a slug repeats across domains. Slugs are case-sensitive: `Ab` and `ab` are two links. For the short.io importer, `POST /api/links` with `source: "shortio-import"` also takes `shortioId` and `createdAt`. An import takes no defaults from the domain's `defaultTemplate`, so an imported link keeps the expiry, UTM parameters, tags and passthrough it had on short.io. A template the import names in `template` still applies.

### Error codes

Every error is `{ "error": { "code": "...", "message": "..." } }`.

| Status | Code | When |
| --- | --- | --- |
| `400` | `invalid_request` | The body, query or path does not match the schema, a hostname is not a DNS name, an edit sends no field, `shortioId` or `createdAt` comes without `source: "shortio-import"`, or template tags plus link tags exceed 20 |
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
| `404` | `not_found` | No such domain, template, tag or link in the account, or no such API route |
| `409` | `slug_taken` | The slug is already a link on that domain |
| `409` | `not_imported` | The link is not a `source: "shortio-import"` link, so it takes no short.io history |
| `409` | `shortio_id_taken` | A link with that short.io id exists |
| `409` | `conflict` | The link changed between the read and the write of an edit or delete. Fetch it and try again |
| `409` | `domain_exists` | The hostname is already a domain |
| `409` | `domain_in_use` | The domain still has links |
| `409` | `template_exists` | The template name is taken in the account |
| `409` | `template_in_use` | The template is a domain's default |
| `409` | `tag_in_use` | A link still has the tag |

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

## Auth seam for contributors

| Piece | Where | What it does |
| --- | --- | --- |
| `AuthProps` | `src/auth/props.ts` | The shape in `ctx.props`: `via: 'oauth'` (`accountId`, `identityId`, `identityKey`) or `via: 'api_token'` (`accountId`, `tokenId`). `parseAuthProps(x)` validates it and returns `null` for anything else. |
| `guardApi(handler)` | `src/auth/guard.ts` | Wraps every `apiHandlers` entry. Rejects props that do not parse, and re-checks the allow-list for OAuth callers. |
| `GRANTED_SCOPES` | `src/auth/scopes.ts` | The one scope list (`admin`), read-only. The provider advertises and requires it, consent and sign-in grant it, and the OpenAPI security requirement names it. Copy it (`[...GRANTED_SCOPES]`) where a mutable `string[]` is needed. |
| `requireAuth`, `c.var.auth` | `src/api/app.ts` | Hono middleware that exposes the validated `AuthProps` to routes. |
| `register<Resource>Routes(app)` | `src/api/*.ts` | One module per REST resource. It defines routes with `createRoute` (paths relative to `/api`), reads `c.var.auth.accountId`, and is called from `createApiApp()`. |
| `apiHandlers['/mcp']` | `src/provider.ts` | Where the MCP handler goes. Keep it wrapped as `guardApi(<handler>)`: without the wrapper the allow-list re-check is skipped silently. Tools read `parseAuthProps(getMcpAuthContext().props)`. |

Scope every query by `accountId` from the props, never by anything in the request. Import `z` from `@hono/zod-openapi` so there is one zod copy. Return errors with `apiError()` from `src/http.ts`. The allow-list check is `isAllowed()` in `src/config.ts`; nothing else parses the list.

MCP tools (issue [#6](https://github.com/andrewconnell/slingshot/issues/6)) and CSV apply (issue [#7](https://github.com/andrewconnell/slingshot/issues/7)) call the services in `src/{links,domains,templates,tags}/` in-process. A service trusts its input to be the output of the zod schema its REST route validates with: `CreateLinkBody` and `UpdateLinkBody` in `src/links/schemas.ts`, and the domain and template body schemas in `src/api/domains.ts` and `src/api/templates.ts`. Parse every input through that schema before the call, so URLs are stored as `href`, dates in UTC and tags trimmed. A key whose value is `undefined` means "not given", the same as an absent key. `null` clears a value.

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
| `test/setup-kv-timing.ts` | Setup file that stubs `kvTiming.sleep`, so no test waits for the 1.1 s KV retry or the 10 s reconcile |

`test/no-network.ts` installs `mockFetch({})` before every test, so any outbound `fetch` a test does not mock throws.

## Deploy your instance

The Worker never holds a Cloudflare API token. Only the deploy workflow does, as a GitHub secret.

1. Create the Cloudflare resources, in the dashboard or with `wrangler d1 create` and `wrangler kv namespace create` run by you: one D1 database, one KV namespace for links (`LINKS`), and one for OAuth state (`OAUTH_KV`).
1. Create a GitHub OAuth app with the callback URL `https://<admin host>/oauth/callback/github`.
1. Create a Microsoft Entra app registration. Supported account types: any organizational directory and personal Microsoft accounts. Web redirect URI: `https://<admin host>/oauth/callback/microsoft`. Add a client secret.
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
    | `OAUTH_GITHUB_CLIENT_ID` | The GitHub OAuth app's client id |
    | `OAUTH_GITHUB_CLIENT_SECRET` | The GitHub OAuth app's client secret |
    | `OAUTH_MICROSOFT_CLIENT_ID` | The Entra app's application (client) id |
    | `OAUTH_MICROSOFT_CLIENT_SECRET` | The Entra app's client secret value |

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

    Count by IP and choose **Block**. Suggested thresholds:

    | Plan | Requests | Period | Block for |
    | --- | --- | --- | --- |
    | Free | 10 | 10 seconds | 10 seconds (the only period and duration the Free plan offers) |
    | Pro and above | 20 | 1 minute | 10 minutes |

    One person signing in sends about 5 of these requests (register, consent page, consent answer, callback, token exchange), spread over the time the person takes to click and sign in, so the limits do not get in the way. Raise them if several clients sign in at once from the same IP.

    These endpoints need no sign-in, so without a limit anyone who finds the hostname can script them, and every call writes to KV. On the Workers Free plan, the account has 1,000 KV writes a day, shared with `LINKS`: a flood of these calls locks out sign-in, token refresh and link changes until the daily limit resets. On Workers Paid, KV writes over the included amount are billed. The rule limits the rate per IP; it does not cap the daily total, so it slows abuse rather than prevents it. A Workers rate-limiting binding in the Worker itself is a possible follow-up.

1. Sign in once from an MCP client. The Worker answers with the 403 "Sign-in refused" page, which shows your own identity key. Put that key in `CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES` and deploy again.

The allow-list secret is set in step 4, before you know your key, and it must not be empty, because the deploy's settings check fails on an empty value. Use this placeholder for the first deploy. It parses, but Entra never issues a nil tenant or object id, so the Worker denies everyone:

```text
microsoft:00000000-0000-0000-0000-000000000000/00000000-0000-0000-0000-000000000000
```

Do not use a real-looking entry such as `github:1`: that is a real GitHub account, and it could sign in. A malformed entry makes sign-in answer `500` without showing your key, so copy the placeholder exactly.

The deploy workflow fills the D1 and KV ids into `wrangler.toml` at deploy time, uploads the allow-list and both client secrets as Worker secrets, and passes the hostname and both client ids as plain Worker vars. See [`docs/build-code-release.md`](../../docs/build-code-release.md) for the release gate and the runbook.
