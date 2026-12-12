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
| `/mcp` | MCP server (answers `501` until issue #6) | yes |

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

Replace each `<...>` with a real value; never copy an example id into the secret. An empty list is valid and lets nobody in. A malformed entry fails closed: nobody signs in, and the Worker answers `500` naming the setting, never its value.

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
  -H "Authorization: Bearer $SLINGSHOT_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"laptop cli"}'

curl https://links.example.com/api/tokens \
  -H "Authorization: Bearer $SLINGSHOT_TOKEN"

curl -X DELETE https://links.example.com/api/tokens/<id> \
  -H "Authorization: Bearer $SLINGSHOT_TOKEN"
```

A token is `slt_` plus 43 base64url characters (32 random bytes). Only its SHA-256 (lowercase hex) is stored, so the plaintext cannot be recovered: copy it when it is created. No slow hash is needed. A slow hash protects low-entropy passwords from offline guessing, and a 256-bit random token cannot be guessed whatever the hash speed. A deterministic hash also lets the lookup use an index.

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

The test helpers are in `test/helpers/`:

| Helper | What it does |
| --- | --- |
| `signInWithGitHub(id)` | Runs the whole sign-in against a mocked GitHub and returns an access token (`signInWithMicrosoft` does the same for Microsoft) |
| `createApiToken(db, accountId, name, now)` | Creates an API token in `src/tokens/store.ts` and returns the plaintext once |
| `mockFetch(routes)` | Mocks outbound `fetch`; an unmocked request throws, so tests never reach the network |
| `captureLogs()` | Records every `console.*` call, to assert that no token, code or secret was logged |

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
