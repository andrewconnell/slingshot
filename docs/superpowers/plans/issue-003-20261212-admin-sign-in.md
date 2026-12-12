# Admin Sign-in Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the `slingshot-admin` Worker into an OAuth 2.1 authorization server and protected resource: MCP clients register (DCR or CIMD) and sign in through GitHub or Microsoft (personal or any work tenant), only allow-listed identities get in, the CLI and scripts use hashed API tokens, the discovery documents are served, and a deploy workflow ships it behind the release gate.

**Architecture:** One `OAuthProvider` (`@cloudflare/workers-oauth-provider` 1.x, combined mode) is the Worker's default export, built once per isolate from the configured admin hostname. It owns `/oauth/token`, `/oauth/register` and the two OAuth `/.well-known` documents. Requests under `/api` and `/mcp` need a token (an OAuth access token, or an API token resolved by `resolveExternalToken`) and reach their handler through one `guardApi()` wrapper with validated `AuthProps` in `ctx.props`; everything else (the consent page, the GitHub and Microsoft callbacks, the server card, `api-catalog`, `openapi.json`) is a Hono app in `defaultHandler`. The REST API is an `OpenAPIHono` app that issues #4 extends; issue #6 mounts its MCP handler at `/mcp` in place of this plan's placeholder.

**Tech Stack:** TypeScript (strict), Cloudflare Workers, D1, KV, `@cloudflare/workers-oauth-provider` 1.4.2, Hono 4.13.26 (not 5.x, see Decisions), `@hono/zod-openapi` 1.6.4, zod 4.6.7, jose 6.3.1, Wrangler 4.173.1, Vitest 5.1.2 with `@cloudflare/vitest-plugin` 1.11.3 (istanbul coverage). Versions verified against npm and the packages' shipped docs and `.d.ts` on 2026-12-12.

**Spec:** `docs/superpowers/specs/issue-1066-20261212-slingshot-shortlinks-design.md`, sections "Admin Worker → Auth", "Admin Worker → Discovery documents", "Admin Worker → Domains" (no Cloudflare token in the Worker), "Deployment and instance configuration". Issue: #3. Branch `issue-003-admin-sign-in`, stacked on `issue-002-redirect`. This plan edits no `packages/redirect` file and no `deploy-slingshot-redirect.yml`.

**What issue #2 leaves on this branch** (from its plan, `issue-002-20261212-redirect-worker.md`; read the merged code, not this summary, and adapt names if they shipped differently):

- `packages/core` exports `ADMIN_PATHS = { api: '/api', openapi: '/openapi.json', mcp: '/mcp', mcpServerCard: '/.well-known/mcp/server-card.json' }`, `API_CATALOG_CONTENT_TYPE` (`application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"`), `isHostname(value: string): boolean`, and `apiCatalog(adminHostname: string)` (linkset anchoring `https://<host>/api` → `openapi.json` and `https://<host>/mcp` → the server card). The admin Worker serves exactly those paths and reuses `apiCatalog`.
- `packages/admin/package.json` has `types:check` (`wrangler types --include-runtime=false --check`) run first by `typecheck`.
- `scripts/fill-instance-ids.mts`: `fillInstanceIds(toml, { d1DatabaseId, kvLinksId })` plus a CLI that rewrites a `wrangler.toml` in place from `CLOUDFLARE_D1_DATABASE_ID` and `CLOUDFLARE_KV_LINKS_NAMESPACE_ID`, with a test that runs it over `packages/admin/wrangler.toml`.
- `.github/settings-names.json` registers `CI_DEPLOY_ENABLED` (var, optional), `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` (secret), `CLOUDFLARE_D1_DATABASE_ID`, `CLOUDFLARE_KV_LINKS_NAMESPACE_ID`, `CLOUDFLARE_WORKER_ADMIN_HOSTNAME`.
- `deploy-slingshot-redirect.yml` is the template for the admin deploy: job `if: vars.CI_DEPLOY_ENABLED == 'true'`, inline `actions/setup-node` without an npm cache, `npm ci`, the gate, `fill-instance-ids.mts`, `npx wrangler deploy --var …`. Hostnames are attached as Workers Custom Domains outside the deploy, so the deploy token needs no zone permissions.
- `docs/build-code-release.md` §4 says the admin deploy (and D1 migrations) arrive with "issue #4"; this plan delivers them in #3 and corrects those lines.

**Library facts this plan relies on** (from `@cloudflare/workers-oauth-provider` 1.4.2 `README.md`, `docs/*.md` and `dist/oauth-provider.d.ts`):

- `new OAuthProvider<Env>({ apiHandlers, defaultHandler, authorizeEndpoint, tokenEndpoint, clientRegistrationEndpoint, scopesSupported, requiredScopes, resourceMetadata: { resource }, resolveExternalToken, clientIdMetadataDocumentEnabled, onError })`. `resourceMetadata.resource` is required; a bare origin covers every path. The KV binding must be named `OAUTH_KV`. CIMD needs the `global_fetch_strictly_public` compatibility flag.
- The provider serves `/.well-known/oauth-authorization-server` and `/.well-known/oauth-protected-resource`, answers an unauthenticated API request with `401` and `WWW-Authenticate: Bearer … resource_metadata="…"`, sets `ctx.props` (decrypted grant props, or what `resolveExternalToken` returned) and `ctx.auth` before calling an API handler, and puts the helpers on `env.OAUTH_PROVIDER` for every handler.
- Its own access tokens have the form `userId:grantId:secret`; `resolveExternalToken({ token, request, env })` is called only for other shapes and must return `{ props, audience }` (audience = the configured resource) or `null`.
- Consent and upstream helpers on `env.OAUTH_PROVIDER`: `parseAuthRequest(req)`, `describeConsent(authReq)` → `{ clientName, clientDomain?, redirectHost, redirectIsLoopback, scope }`, `beginConsent(authReq)` → `{ handle, headers }`, `approveConsent(req, handle, { scope })` → `{ request, headers }`, `denyConsent(req, handle)` → `{ redirectTo, headers }`, `beginUpstream(authReq, { data, headers })` → `{ state, headers }`, `finishUpstream<Data>(req)` → `{ request, data, headers }`, `completeAuthorization({ request, userId, metadata, scope, props })` → `{ redirectTo }`, `listUserGrants(userId, { cursor })` → `{ items: { id }[], cursor? }`, `revokeGrant(grantId, userId)`. `userId` must not contain `:`. Errors: `AuthorizationError` (`redirectTo` set only when a redirect is safe), `CimdFetchError`; both constructors are public. `authorizationErrorRedirect(request, code, description?)` builds an error redirect.
- `McpAgent.serve('/mcp')` and `createMcpHandler()` from `agents` return `{ fetch(request, env, ctx) }`, so issue #6 drops one into `apiHandlers['/mcp']`.

## Global Constraints

- Public repo, MIT. No instance values in the tree: no `account_id`, `routes`, `zone_name`, hostnames, or real D1 or KV ids in any `wrangler.*` file; ids are `PLACEHOLDER_SET_BY_BOOTSTRAP`. Instance values (ids, admin hostname, allow-list, OAuth client ids and secrets) come from GitHub vars and secrets at deploy time. Never link to the private `andrewconnell.com` repo. The spec's own domains and `example.test` may appear in docs and tests.
- No task runs `wrangler deploy`, `wrangler versions …`, `wrangler secret …`, anything with `--remote`, `gh variable set`, `gh secret set`, or changes live GitHub or Cloudflare settings. `--remote` appears only inside the deploy workflow. `npm run types -w packages/admin` (`wrangler types`) is local and allowed.
- Tests never touch the network: GitHub, Microsoft and CIMD hosts are mocked with `test/helpers/fetch-mock.ts` (Task 5), which throws on any unmocked request.
- TypeScript only, `strict: true`. Data from outside (D1 rows, KV, JSON bodies, provider responses, `ctx.props`, env vars) is `unknown` until narrowed. `any` only with a `// reason:` comment.
- `packages/admin` coverage thresholds stay at 100 for statements, branches, functions and lines. `/* v8 ignore next -- @preserve */` only on a genuinely unreachable guard, with a comment saying why.
- `packages/admin/wrangler.toml` keeps `[observability.logs] invocation_logs = false` (its comment says why: requests carry OAuth codes and tokens in query strings). Code never logs a request URL, query string, header, body, token, code, client secret or `ctx.props`; logs carry only fixed messages and error codes.
- The admin Worker never holds a Cloudflare API token: no binding, var or secret named like `CLOUDFLARE_API_TOKEN` or `*_API_TOKEN` reaches its `env` (pinned by a test in Task 1). `CLOUDFLARE_API_TOKEN` exists only as a GitHub secret read by Wrangler in the deploy workflow.
- Workflow rules (ADR 0007/0008): third-party actions SHA-pinned with `# vX.Y.Z` and recorded in `actions.lock` (`npm run actions:lock`, verify with `npm run actions:lock:verify`); top-level `permissions: contents: read`; `defaults.run.shell: bash`; `persist-credentials: false` except the gate's `filter: blob:none` checkout, which carries `# zizmor: ignore[artipacked]`; `${{ }}` reaches `run:` only through `env:`; local actions as `./.github/actions/<name>`; a `lock-local-deps` job only if the workflow calls a composite action that uses remote actions. Must pass `npm run lint:workflows` and `npm run lint:workflows:security`.
- Every GitHub var or secret a workflow references is registered in `.github/settings-names.json` per `docs/ci-naming-conventions.md`, and its `env:` key is its R5 mirror (the same name).
- Markdown prose unwrapped (one line per paragraph); ordered lists `1.` on every item; domains and URLs in prose that are not links are inline code.
- Commits: Conventional Commits, title ≤ 50 chars, no emoji, bullet body lowercase-first wrapped at 72, footer `related #3` (`closes #3` only on Task 11's commit), then `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Commit with `git commit --no-gpg-sign` (signing is broken; approved).
- Verification set, as applicable per task: `npm run typecheck`, `npm test -w packages/admin` (and `npm run test:coverage -w packages/admin` where coverage can move), `npm run typecheck:scripts`, `npm run test:scripts`, `npm run lint:workflows`, `npm run lint:workflows:security`, `npm run actions:lock:verify`.

## Decisions this plan makes (check before executing)

1. **Hono 4.13.26, not 5.x.** Hono 5.0.0 shipped 2026-12-08; `@hono/zod-openapi` 1.6.4 is developed and tested against Hono 4. Move to 5 in a separate dependency PR once zod-openapi does.
1. **Combined `OAuthProvider`, not the split `OAuthAuthorizationServer` + `OAuthResourceServer` classes.** One Worker is both the authorization server and its only resource, which is the shape `OAuthProvider` serves; the split adds routing code for no gain.
1. **The protected resource is the bare admin origin** (`https://<hostname>`), so one token audience covers `/api` and `/mcp`. REST and MCP are one product surface with one permission level.
1. **Admin hostname is configuration, not the request's Host.** Var `CLOUDFLARE_WORKER_ADMIN_HOSTNAME`; the provider is built once per isolate from it; a request for any other host gets `421 Misdirected Request`; an empty or invalid value gets `500` with a fixed message. A Host header can then never pick the issuer or audience.
1. **Both DCR (`/oauth/register`, the issue's criterion) and CIMD** (`clientIdMetadataDocumentEnabled: true` plus the `global_fetch_strictly_public` flag). MCP 2026-07-28 prefers CIMD and deprecates DCR; supporting both costs one option and one flag.
1. **One scope, `admin`**, advertised as `scopesSupported` and `requiredScopes`, granted on every approval. v1 has one permission level (full access to the account); handlers do not check scopes. API tokens carry no scopes.
1. **Consent page on every authorization, no "remember".** Required with DCR (confused-deputy guidance); remembering needs another secret and saves one click for one user.
1. **Allow-list is an env var, not D1 rows.** `CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES`, comma or whitespace separated `github:<numeric user id>` and `microsoft:<tid>/<oid>` entries. The spec and the schema comment in `0001_initial.sql` both call the allow-list instance configuration. An invalid entry fails closed (no one signs in; `500` page naming the setting). `identity` rows are written at the first allowed sign-in and map the provider identity to the account.
1. **Identity keys:** GitHub's numeric user id (logins can be renamed and reused); Microsoft's `tid` + `oid` from the validated ID token (`oid` is immutable and the same across apps; `sub` is per app registration). Scope `openid profile` (needed for `oid`).
1. **One fixed account in v1:** id `00000000-0000-4000-8000-000000000001`, name `default`, created by the first allowed sign-in (`ON CONFLICT DO NOTHING`); every allow-listed identity joins it. Deterministic, no "pick the oldest account" query; multi-account later maps allow-list entries to accounts.
1. **Refused sign-in renders a local `403` page that shows the caller's identity key** (escaped) and how to add it to the allow-list, instead of an `access_denied` redirect. It shows people only their own provider id, and it is how an operator learns the value to configure. The client's authorization simply never completes.
1. **Removing an identity from the allow-list cuts off its OAuth sessions on their next request:** `guardApi()` re-checks the allow-list for OAuth props, revokes all of that identity's grants, and answers `401`. API tokens belong to the account and stay valid until revoked.
1. **API tokens:** `slt_` + 43 base64url chars (32 bytes from `crypto.getRandomValues`), stored as lowercase hex SHA-256 in `api_token.token_hash`. No slow hash: slow hashes protect low-entropy passwords from offline guessing; a 256-bit random token cannot be guessed whatever the hash speed, and an unsalted deterministic hash is what makes the indexed lookup by hash possible. Shown once at create (`Cache-Control: no-store`), never returned again. `last_used_at` updated at most once a minute per token (one conditional `UPDATE`). Revoked tokens are refused by the lookup (`revoked_at IS NULL`).
1. **Auth seam:** `AuthProps` in `ctx.props` (`via: 'oauth' | 'api_token'`, `accountId`, plus `identityId`/`identityKey` or `tokenId`), validated by `parseAuthProps()`, enforced by `guardApi()` around every `apiHandlers` entry, and exposed to Hono routes as `c.var.auth` by `requireAuth`. Issue #4 adds `register*Routes(app)` modules to `createApiApp()`; issue #6 replaces `mcpPlaceholder` with its handler and reads `parseAuthProps(getMcpAuthContext().props)`.
1. **Paths follow core's `ADMIN_PATHS` (issue #2):** REST base `/api` (no version segment; a breaking change would get a new prefix), OpenAPI at `/openapi.json` (public, outside the protected prefix), server card at `/.well-known/mcp/server-card.json`, MCP at `/mcp`; consent at `/authorize`; callbacks `/oauth/callback/github` and `/oauth/callback/microsoft` (separate paths, and the state's stored provider must match the path, against provider mix-up); `/mcp` answers a JSON-RPC `501` after auth until #6. Added `GET /api/me` (who the token belongs to) so the CLI (#5) can verify a token and both auth paths have one test target.
1. **Admin-only D1 queries live in `packages/admin`** (`src/tokens/store.ts`, `src/auth/identity.ts`), not `core`: nothing else reads tokens or identities.
1. **Worker configuration:** non-secret values are `[vars]` with empty defaults in `wrangler.toml` (overridden at deploy with `wrangler deploy --var`); secrets are listed in `[secrets] required` (types) and uploaded with `wrangler deploy --secrets-file`. `npm run types` gains `--strict-vars=false` so vars type as `string`.
1. **D1/KV ids are filled by issue #2's `scripts/fill-instance-ids.mts`, extended for `OAUTH_KV`:** KV ids are matched to their block's `binding` (`LINKS` → `CLOUDFLARE_KV_LINKS_NAMESPACE_ID`, `OAUTH_KV` → `CLOUDFLARE_KV_OAUTH_NAMESPACE_ID`) instead of "exactly one KV placeholder". The extension lands in Task 1, because adding `OAUTH_KV` to `packages/admin/wrangler.toml` breaks #2's test of that file otherwise.
1. **The admin hostname is attached as a Workers Custom Domain once, by the operator** (dashboard), like #2's shortlink hostnames: no route or domain in config, no `--domain` on deploy, no zone permissions on the deploy token.
1. **D1 migrations run in the admin deploy**, before `wrangler deploy` (`wrangler d1 migrations apply DB --remote`), so new code never meets an old schema; the redirect deploy never runs them (#2's decision).
1. **New setting names** (beside #2's): `CLOUDFLARE_KV_OAUTH_NAMESPACE_ID`, `CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES`, `OAUTH_GITHUB_CLIENT_ID`, `OAUTH_MICROSOFT_CLIENT_ID` (vars), `OAUTH_GITHUB_CLIENT_SECRET`, `OAUTH_MICROSOFT_CLIENT_SECRET` (secrets). The Worker reads the same names (R5). The `_TEAM_ID`/`_KEY_ID` OAuth suffixes (Apple, from the source repo) are removed from the convention.
1. **Outbound mocks use `vi.spyOn(globalThis, 'fetch')`**, not MSW: the main Worker runs in the test isolate, no new dependency, and unmatched requests throw.
1. **Microsoft JWKS is fetched on each Microsoft sign-in**, not cached: sign-ins are rare, and it keeps the verifier deterministic in tests.
1. **Not in this issue:** `ai-catalog.json` (#8), REST resources other than tokens and `me` (#4), MCP tools (#6), `OAUTH_KV` purge cron (#9; KV TTLs expire records meanwhile).

## Review Focus

1. A Microsoft ID token whose `iss` names a different tenant than its `tid`, a token for another app (`aud`), an expired token, or one signed by an unknown key → sign-in refused (Task 5 tests each).
1. An access token, API token, upstream code, PKCE verifier or client secret written to the Worker's logs → the full-flow test captures every `console.*` call and asserts none of those strings appear (Task 7, Task 8).
1. An identity removed from the allow-list keeps a refresh token → its next API call gets `401` and its grants are revoked (Task 4 test).
1. A DCR client registers with `client_name` `<script>alert(1)</script>` → the consent page shows it escaped, and the page sends `frame-ancestors 'none'` (Task 7 test).
1. A revoked API token, an API token of another account, or a revoke call for another account's token id → `401` and `404` respectively, never success (Task 8 tests).

---

### Task 1: Admin dependencies, bindings and configuration

**Files:**
- Modify: `packages/admin/package.json`, `packages/admin/wrangler.toml`, `packages/admin/tsconfig.json`, `packages/admin/vitest.config.mts`, `packages/admin/worker-configuration.d.ts` (regenerated), `package-lock.json`, `scripts/fill-instance-ids.mts`, `scripts/fill-instance-ids.test.mts`
- Create: `packages/admin/test/bindings.test.ts`

**Interfaces:**
- Consumes: issue #2's `fillInstanceIds(toml, { d1DatabaseId, kvLinksId })` and its CLI (read the file first; keep its existing behavior and tests passing).
- Produces:
  - `fillInstanceIds(toml: string, ids: { d1DatabaseId: string; kvLinksId: string; kvOauthId?: string }): string`: each `id = "PLACEHOLDER_SET_BY_BOOTSTRAP"` inside a `[[kv_namespaces]]` block is replaced by the id for that block's `binding` (`LINKS` → `kvLinksId`, `OAUTH_KV` → `kvOauthId`); a placeholder in a block whose binding has no id, or an unknown binding, throws an error naming the setting (`CLOUDFLARE_KV_OAUTH_NAMESPACE_ID` for `OAUTH_KV`); `kvOauthId` uses the same 32-lowercase-hex check as `kvLinksId`; the D1 rule and the final "no placeholder left" check stay. The CLI also reads `CLOUDFLARE_KV_OAUTH_NAMESPACE_ID` from the environment (optional; only needed when the file has an `OAUTH_KV` placeholder).
  - `Env` gains `OAUTH_KV: KVNamespace`, `CLOUDFLARE_WORKER_ADMIN_HOSTNAME: string`, `CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES: string`, `OAUTH_GITHUB_CLIENT_ID: string`, `OAUTH_MICROSOFT_CLIENT_ID: string`, `OAUTH_GITHUB_CLIENT_SECRET: string`, `OAUTH_MICROSOFT_CLIENT_SECRET: string`. Test env values (used by every later test through `env` from `cloudflare:workers`): hostname `example.test`; allow-list `github:1001, microsoft:9188040d-6c67-4c5b-b112-36a304b66dad/00000000-0000-0000-1111-222233334444, microsoft:11111111-2222-3333-4444-555555555555/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee`; `OAUTH_GITHUB_CLIENT_ID` `test-github-client`; `OAUTH_GITHUB_CLIENT_SECRET` `test-github-secret`; `OAUTH_MICROSOFT_CLIENT_ID` `22222222-3333-4444-5555-666666666666`; `OAUTH_MICROSOFT_CLIENT_SECRET` `test-microsoft-secret`.

- [ ] **Step 1: Write the failing test** `test/bindings.test.ts`:

```ts
import { env } from 'cloudflare:workers';
it('binds OAUTH_KV', () => expect(env.OAUTH_KV).toBeDefined());
it('holds no Cloudflare API token', () => {
  expect(Object.keys(env).filter((k) => /API_TOKEN|CLOUDFLARE_ACCOUNT_ID/.test(k))).toEqual([]);
});
it('has the test instance configuration', () => {
  expect(env.CLOUDFLARE_WORKER_ADMIN_HOSTNAME).toBe('example.test');
  expect(env.OAUTH_GITHUB_CLIENT_SECRET).toBe('test-github-secret');
});
```

  And in `scripts/fill-instance-ids.test.mts`: `packages/admin/wrangler.toml` (after Step 4) with all three ids → the `LINKS` block gets `kvLinksId`, the `OAUTH_KV` block gets `kvOauthId`, no placeholder left; the same file without `kvOauthId` throws naming `CLOUDFLARE_KV_OAUTH_NAMESPACE_ID`; a `kvOauthId` of `XYZ` throws; `packages/redirect/wrangler.toml` with only `d1DatabaseId` and `kvLinksId` still passes; a KV block whose binding is `OTHER` with a placeholder throws. Replace #2's assertion that the admin file passes with two ids.

- [ ] **Step 2: Run** `npm test -w packages/admin` and `node --test scripts/fill-instance-ids.test.mts`. Expected: FAIL (`OAUTH_KV` undefined; no `kvOauthId` support).
- [ ] **Step 3: Dependencies.** From the repo root: `npm install -w packages/admin @andrewconnell/slingshot-core@* @cloudflare/workers-oauth-provider@^1.4.2 hono@^4.13.26 @hono/zod-openapi@^1.6.4 zod@^4.6.7 jose@^6.3.1` (runtime `dependencies`; core as `"*"`, as #2 did for redirect). Add `--strict-vars=false` to both the `types` and `types:check` scripts.
- [ ] **Step 4: `wrangler.toml`.** Keep everything that is there, including `invocation_logs = false` and its comment. Add:
  - `compatibility_flags = ["global_fetch_strictly_public"]` (comment: CIMD fetches client metadata documents; outbound fetch may reach only public addresses).
  - `[vars]` with `CLOUDFLARE_WORKER_ADMIN_HOSTNAME = ""`, `CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES = ""`, `OAUTH_GITHUB_CLIENT_ID = ""`, `OAUTH_MICROSOFT_CLIENT_ID = ""`, commented: instance values, set by the deploy workflow with `--var`; empty means the Worker refuses to serve or sign anyone in.
  - `[secrets]` `required = ["OAUTH_GITHUB_CLIENT_SECRET", "OAUTH_MICROSOFT_CLIENT_SECRET"]`, commented: uploaded by the deploy workflow with `--secrets-file`.
  - a second `[[kv_namespaces]]` with `binding = "OAUTH_KV"` and `id = "PLACEHOLDER_SET_BY_BOOTSTRAP"`, commented: OAuth grants, tokens (hashed) and clients, owned by `workers-oauth-provider`.
- [ ] **Step 5: `tsconfig.json`:** add `"resolveJsonModule": true` (Task 9 imports the root `package.json` version). `vitest.config.mts`: add the six instance values from Interfaces to `miniflare.bindings` beside `TEST_MIGRATIONS`, and `restoreMocks: true` under `test`.
- [ ] **Step 6: Regenerate types:** `npm run types -w packages/admin`. Expected: `worker-configuration.d.ts` lists `OAUTH_KV: KVNamespace`, the four vars as `string`, the two secrets as `string`.
- [ ] **Step 7: Extend `fillInstanceIds`** and its CLI as in Interfaces.
- [ ] **Step 8: Run** `npm run typecheck && npm test -w packages/admin && npm run typecheck:scripts && npm run test:scripts && node scripts/no-committed-ids.mts`. Expected: PASS, exit 0.
- [ ] **Step 9: Commit** `build(admin): add auth dependencies and bindings` (bullets: oauth provider, hono, zod-openapi, jose, core; OAUTH_KV and instance vars; fill-instance-ids knows OAUTH_KV; strict-vars off), footer `related #3`.

### Task 2: Instance configuration parsing

**Files:**
- Create: `packages/admin/src/config.ts`, `packages/admin/test/config.test.ts`

**Interfaces:**
- Produces:
  - `class ConfigError extends Error` (message names the setting, never its value)
  - `adminOrigin(env: Pick<Env, 'CLOUDFLARE_WORKER_ADMIN_HOSTNAME'>): string` → `https://<hostname>`; throws `ConfigError` unless core's `isHostname(hostname)` (issue #2) is true
  - `type IdentityKey = string` (`github:<id>` or `microsoft:<tid>/<oid>`, lowercase)
  - `githubIdentityKey(id: number): IdentityKey`, `microsoftIdentityKey(tid: string, oid: string): IdentityKey` (lowercases)
  - `parseAllowList(raw: string): ReadonlySet<IdentityKey>`: splits on `/[\s,]+/`, drops empties, lowercases, validates each against `^github:[1-9][0-9]{0,19}$` or `^microsoft:<guid>/<guid>$` (`<guid>` = `[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}`); throws `ConfigError('CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES: entry N is not github:<id> or microsoft:<tid>/<oid>')` (N 1-based) on the first bad entry. An empty string yields an empty set (no one may sign in).

- [ ] **Step 1: Write the failing tests:**
  - `adminOrigin({ CLOUDFLARE_WORKER_ADMIN_HOSTNAME: 'links.andrewconnell.com' })` → `https://links.andrewconnell.com`; `''`, `'Links.Example.com'`, `'example'`, `'https://x.test'`, `'x.test/path'` throw `ConfigError` whose message contains `CLOUDFLARE_WORKER_ADMIN_HOSTNAME` and not the value.
  - `parseAllowList('github:1001, microsoft:9188040D-6C67-4C5B-B112-36A304B66DAD/00000000-0000-0000-1111-222233334444\nmicrosoft:11111111-2222-3333-4444-555555555555/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee')` has size 3 and contains the lowercased Microsoft key.
  - `parseAllowList('')` and `parseAllowList(' , ')` → size 0.
  - throws for `github:octocat`, `github:0`, `gitlab:1`, `microsoft:not-a-guid/x`, `microsoft:<guid>` (no oid); the message for `'github:1, bad'` contains `entry 2`.
  - `githubIdentityKey(1001)` → `github:1001`; `microsoftIdentityKey('AB…', 'CD…')` lowercases both.
- [ ] **Step 2: Run** `npm test -w packages/admin -- test/config.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement** `src/config.ts` with the signatures above.
- [ ] **Step 4: Run** `npm run typecheck && npm run test:coverage -w packages/admin`. Expected: PASS at 100%.
- [ ] **Step 5: Commit** `feat(admin): parse hostname and allow-list`, `related #3`.

### Task 3: API tokens and their store

**Files:**
- Create: `packages/admin/src/tokens/token.ts`, `packages/admin/src/tokens/store.ts`, `packages/admin/test/tokens.test.ts`

**Interfaces:**
- Produces:
  - `API_TOKEN_PATTERN = /^slt_[A-Za-z0-9_-]{43}$/`
  - `generateApiToken(): string` (`slt_` + base64url, no padding, of 32 bytes from `crypto.getRandomValues`)
  - `isApiTokenFormat(token: string): boolean`
  - `hashApiToken(token: string): Promise<string>` (lowercase hex SHA-256 of the UTF-8 token, 64 chars, `crypto.subtle.digest`)
  - `interface TokenSummary { id: string; name: string; createdAt: string; lastUsedAt: string | null; revokedAt: string | null }`
  - `createApiToken(db: D1Database, accountId: string, name: string, now: Date): Promise<{ token: string; summary: TokenSummary }>` (id `crypto.randomUUID()`, stores only the hash)
  - `listApiTokens(db: D1Database, accountId: string): Promise<TokenSummary[]>` (`ORDER BY created_at DESC, id`; never selects `token_hash`)
  - `revokeApiToken(db: D1Database, accountId: string, id: string, now: Date): Promise<boolean>` (`UPDATE api_token SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ? AND account_id = ?`; true when `meta.changes === 1`; revoking twice keeps the first time and still returns true)
  - `resolveApiToken(db: D1Database, token: string, now: Date): Promise<{ tokenId: string; accountId: string } | null>`: `null` unless `isApiTokenFormat`; looks up `token_hash = ? AND revoked_at IS NULL`; on a hit runs `UPDATE api_token SET last_used_at = ? WHERE id = ? AND (last_used_at IS NULL OR last_used_at < ?)` with `now` and `now - 60 s` (both `toISOString()`).
- Consumes: the `account` and `api_token` tables from `packages/core/migrations/0001_initial.sql`.

- [ ] **Step 1: Write the failing tests** (seed a fresh account per test with a `crypto.randomUUID()` id, as `packages/core/test/schema.test.ts` does):
  - `generateApiToken()` matches `API_TOKEN_PATTERN`; two calls differ; `isApiTokenFormat('slt_short')`, `isApiTokenFormat('a:b:c')` are false.
  - `hashApiToken('slt_' + 'A'.repeat(43))` equals the SHA-256 hex computed in the test with `crypto.subtle.digest`; result matches `/^[0-9a-f]{64}$/`.
  - create → the `api_token` row's `token_hash` equals `await hashApiToken(token)`, and no column of the row contains `token`.
  - list returns the new summary (`lastUsedAt: null`, `revokedAt: null`) and nothing from another account; the returned objects have exactly the five `TokenSummary` keys.
  - `resolveApiToken` → `{ tokenId, accountId }` and sets `last_used_at` to `now`; a second call 30 s later leaves it unchanged; a call 61 s later updates it.
  - revoke → `true`; `resolveApiToken` then → `null`; revoke again → `true` and `revoked_at` keeps the first time; revoke with the other account's id → `false`; revoke an unknown id → `false`.
  - `resolveApiToken` of a well-formed but unknown token → `null`; of `'not-a-token'` → `null` without querying (assert with a `db` stub whose `prepare` throws).
- [ ] **Step 2: Run** `npm test -w packages/admin -- test/tokens.test.ts`. Expected: FAIL (modules missing).
- [ ] **Step 3: Implement** both modules with the signatures above; D1 rows are narrowed field by field.
- [ ] **Step 4: Run** `npm run typecheck && npm run test:coverage -w packages/admin`. Expected: PASS at 100%.
- [ ] **Step 5: Commit** `feat(admin): add hashed API token store`, `related #3`.

### Task 4: Auth props, identities and the API guard

**Files:**
- Create: `packages/admin/src/auth/props.ts`, `packages/admin/src/auth/identity.ts`, `packages/admin/src/auth/oauth-api.ts`, `packages/admin/src/auth/guard.ts`, `packages/admin/test/auth.test.ts`

**Interfaces:**
- Consumes: `parseAllowList`, `adminOrigin`, `ConfigError` (Task 2).
- Produces:
  - `type AuthProps = { v: 1; via: 'oauth'; accountId: string; identityId: string; identityKey: string } | { v: 1; via: 'api_token'; accountId: string; tokenId: string }`
  - `parseAuthProps(x: unknown): AuthProps | null` (exact shape; strings non-empty; unknown `via` or `v` → `null`)
  - `DEFAULT_ACCOUNT_ID = '00000000-0000-4000-8000-000000000001'`
  - `ensureIdentity(db: D1Database, provider: 'github' | 'microsoft', subject: string, now: Date): Promise<{ identityId: string; accountId: string }>`: one `db.batch` of `INSERT INTO account … VALUES (DEFAULT_ACCOUNT_ID, 'default', now, now) ON CONFLICT (id) DO NOTHING`, `INSERT INTO identity … ON CONFLICT (provider, subject) DO NOTHING` (new id `crypto.randomUUID()`), `SELECT id, account_id FROM identity WHERE provider = ? AND subject = ?`. For Microsoft, `subject` is `<tid>/<oid>`.
  - `oauthApi(env: Env): OAuthHelpers` → `env.OAUTH_PROVIDER` (read through a local `Env & { OAUTH_PROVIDER?: OAuthHelpers }` type); throws `Error('OAUTH_PROVIDER is missing: the request did not come through OAuthProvider')` when absent.
  - `unauthorized(origin: string): Response` → `401`, JSON `{ "error": { "code": "invalid_token", "message": "Sign in again or use a valid API token." } }`, headers `WWW-Authenticate: Bearer error="invalid_token", resource_metadata="<origin>/.well-known/oauth-protected-resource"` and `Cache-Control: no-store`.
  - `guardApi(handler: { fetch(request: Request, env: Env, ctx: ExecutionContext): Response | Promise<Response> }): { fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> }`: `parseAuthProps(ctx.props)`; `null` → `unauthorized`. For `via: 'oauth'`: parse the allow-list (a `ConfigError` → `500` JSON `{ "error": { "code": "server_misconfigured", "message": "The sign-in allow-list is invalid." } }` and `console.error('allow-list invalid')`); if `identityKey` is not in it, revoke every grant from `oauthApi(env).listUserGrants(identityId, { cursor })` (follow `cursor` until absent) with `revokeGrant(grant.id, identityId)`, then `unauthorized`. Otherwise call `handler.fetch(request, env, ctx)`.

- [ ] **Step 1: Write the failing tests:**
  - `parseAuthProps` accepts both shapes; rejects `null`, `{}`, `v: 2`, `via: 'cookie'`, an `oauth` shape missing `identityKey`, an empty `accountId`.
  - `ensureIdentity(db, 'github', '1001', now)` twice → same `identityId`, `accountId === DEFAULT_ACCOUNT_ID`, one `account` row with that id; a Microsoft subject gets a different identity in the same account.
  - `oauthApi({} as Env)` throws the message above.
  - guard, with a stub handler returning `new Response('ok')` and `ctx` as `{ props, waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext`, and `env` = `{ ...env, OAUTH_PROVIDER: fake }` where `fake.listUserGrants` returns `{ items: [{ id: 'g1' }], cursor: 'c' }` then `{ items: [{ id: 'g2' }] }` and `fake.revokeGrant` records calls:
    - api-token props → `200 ok`, no revocation
    - oauth props for `github:1001` → `200 ok`
    - oauth props for `github:2002` → `401` with the `WWW-Authenticate` above (origin `https://example.test`), and `revokeGrant` called with `('g1', identityId)` and `('g2', identityId)`
    - no props → `401`, handler not called
    - allow-list `'github:x'` (override in `env`) with oauth props → `500` `server_misconfigured`
- [ ] **Step 2: Run** `npm test -w packages/admin -- test/auth.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the four modules.
- [ ] **Step 4: Run** `npm run typecheck && npm run test:coverage -w packages/admin`. Expected: PASS at 100%.
- [ ] **Step 5: Commit** `feat(admin): add auth props, identities, guard`, `related #3`.

### Task 5: GitHub and Microsoft sign-in clients

**Files:**
- Create: `packages/admin/src/upstream/errors.ts`, `packages/admin/src/upstream/pkce.ts`, `packages/admin/src/upstream/github.ts`, `packages/admin/src/upstream/microsoft.ts`, `packages/admin/test/helpers/fetch-mock.ts`, `packages/admin/test/helpers/microsoft.ts`, `packages/admin/test/upstream.test.ts`

**Interfaces:**
- Consumes: `githubIdentityKey`, `microsoftIdentityKey` (Task 2).
- Produces:
  - `class UpstreamError extends Error` (fixed message per failure; never includes a code, token or response body)
  - `interface UpstreamIdentity { provider: 'github' | 'microsoft'; subject: string; key: IdentityKey }`
  - `pkcePair(): Promise<{ verifier: string; challenge: string }>` (verifier: 43 base64url chars from 32 random bytes; challenge: base64url SHA-256 of the verifier)
  - `randomToken(): string` (32 random bytes, base64url; used for the Microsoft nonce)
  - `githubAuthorizeUrl(o: { clientId: string; redirectUri: string; state: string; challenge: string }): string` → `https://github.com/login/oauth/authorize` with `client_id`, `redirect_uri`, `state`, `code_challenge`, `code_challenge_method=S256`, `allow_signup=false` (no `scope`: public profile only)
  - `githubIdentity(o: { code: string; verifier: string; redirectUri: string; clientId: string; clientSecret: string }): Promise<UpstreamIdentity>`: `POST https://github.com/login/oauth/access_token` (`Accept: application/json`, form body `client_id`, `client_secret`, `code`, `redirect_uri`, `code_verifier`); a body without a string `access_token` (GitHub answers `200` with `{ "error": "bad_verification_code" }`) or a non-2xx → `UpstreamError`; then `GET https://api.github.com/user` with `Authorization: Bearer <token>`, `Accept: application/vnd.github+json`, `User-Agent: slingshot-admin`, `X-GitHub-Api-Version: 2022-11-28`; non-2xx or `id` not a positive safe integer → `UpstreamError`. Returns `{ provider: 'github', subject: String(id), key: githubIdentityKey(id) }`. The GitHub token is not kept.
  - `MICROSOFT_AUTHORITY = 'https://login.microsoftonline.com/common'`
  - `microsoftAuthorizeUrl(o: { clientId: string; redirectUri: string; state: string; challenge: string; nonce: string }): string` → `${MICROSOFT_AUTHORITY}/oauth2/v2.0/authorize` with `client_id`, `response_type=code`, `redirect_uri`, `response_mode=query`, `scope=openid profile`, `state`, `nonce`, `code_challenge`, `code_challenge_method=S256`, `prompt=select_account`
  - `microsoftIdentity(o: { code: string; verifier: string; nonce: string; redirectUri: string; clientId: string; clientSecret: string; now?: Date }): Promise<UpstreamIdentity>`: `POST ${MICROSOFT_AUTHORITY}/oauth2/v2.0/token` (form: `client_id`, `client_secret`, `grant_type=authorization_code`, `code`, `redirect_uri`, `code_verifier`, `scope=openid profile`); non-2xx or no string `id_token` → `UpstreamError`. `GET ${MICROSOFT_AUTHORITY}/discovery/v2.0/keys`, then jose `jwtVerify(idToken, createLocalJWKSet(jwks), { audience: clientId, algorithms: ['RS256'], clockTolerance: 60, currentDate: now })`. Then require: `tid` and `oid` are GUIDs, `iss === \`https://login.microsoftonline.com/${tid}/v2.0\`` (multi-tenant issuer check: the issuer must name the token's own tenant), `nonce === o.nonce`. Any failure → `UpstreamError`. Returns `{ provider: 'microsoft', subject: \`${tid}/${oid}\`, key: microsoftIdentityKey(tid, oid) }` (lowercased).
- Test helpers (later tasks and issues #4/#6 reuse them):
  - `mockFetch(routes: Record<string, (req: Request) => Response | Promise<Response>>): { calls: Request[] }` in `test/helpers/fetch-mock.ts`: `vi.spyOn(globalThis, 'fetch')`; route key `"<METHOD> <origin><pathname>"` (query ignored); unmatched → throws `Error('unmocked fetch: <METHOD> <origin><pathname>')`.
  - `captureLogs(): { text(): string }` in the same file: spies `console.log/info/warn/error/debug` and joins every argument (`JSON.stringify` for objects).
  - `test/helpers/microsoft.ts`: constants `MSA_TENANT = '9188040d-6c67-4c5b-b112-36a304b66dad'`, `MSA_OID = '00000000-0000-0000-1111-222233334444'`, `WORK_TENANT = '11111111-2222-3333-4444-555555555555'`, `WORK_OID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'`; `microsoftKeys(): Promise<{ jwks: { keys: JWK[] }; sign(claims: JWTPayload, opts?: { kid?: string; expiresIn?: string }): Promise<string> }>` (jose `generateKeyPair('RS256', { extractable: true })`, `exportJWK`, kid `test-key`); `msClaims(tid, oid, nonce, aud)` → `{ iss: \`https://login.microsoftonline.com/${tid}/v2.0\`, tid, oid, nonce, aud, sub: 'pairwise-sub' }`.

- [ ] **Step 1: Write the failing tests** in `test/upstream.test.ts`:
  - `pkcePair()`: verifier matches `/^[A-Za-z0-9_-]{43}$/`; challenge equals base64url SHA-256 of the verifier.
  - `githubAuthorizeUrl(…)` has exactly the listed query parameters and values.
  - `githubIdentity`: token `200 {"access_token":"gho_x"}` + user `200 {"id":1001,"login":"octo"}` → `{ provider: 'github', subject: '1001', key: 'github:1001' }`; the token request body has `code_verifier` and the user request has `User-Agent: slingshot-admin`. Rejects (`UpstreamError`) for: token `200 {"error":"bad_verification_code"}`; token `500`; user `401`; user `{"id":"1001"}`; user `{"id":0}`.
  - `microsoftAuthorizeUrl(…)` has exactly the listed parameters.
  - `microsoftIdentity` with JWKS mocked from `microsoftKeys()`:
    - MSA token (`MSA_TENANT`, `MSA_OID`) → key `microsoft:9188040d-…/00000000-0000-0000-1111-222233334444`
    - work-tenant token (`WORK_TENANT`, `WORK_OID`) → key `microsoft:11111111-…/aaaaaaaa-…`
    - rejects: `iss` for `WORK_TENANT` with `tid` `MSA_TENANT`; `iss` `https://login.microsoftonline.com/common/v2.0`; `aud` another client id; expired (`expiresIn: '-10m'`); signed by a second key pair whose kid is not in the JWKS; `nonce` mismatch; `oid` missing; token endpoint `400 {"error":"invalid_grant"}`; token `200 {}`.
  - `mockFetch` throws `unmocked fetch: GET https://unmocked.test/` for an unmatched URL.
- [ ] **Step 2: Run** `npm test -w packages/admin -- test/upstream.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the four `src/upstream/` modules and the two helpers.
- [ ] **Step 4: Run** `npm run typecheck && npm run test:coverage -w packages/admin`. Expected: PASS at 100%.
- [ ] **Step 5: Commit** `feat(admin): add GitHub and Microsoft sign-in`, `related #3`.

### Task 6: OAuth provider wiring, API skeleton and the auth seam

**Files:**
- Create: `packages/admin/src/provider.ts`, `packages/admin/src/api/app.ts`, `packages/admin/src/api/errors.ts`, `packages/admin/src/api/me.ts`, `packages/admin/src/mcp.ts`, `packages/admin/src/web/app.ts`, `packages/admin/test/provider.test.ts`
- Modify: `packages/admin/src/index.ts`, `packages/admin/test/index.test.ts`

**Interfaces:**
- Consumes: `adminOrigin`, `ConfigError` (Task 2); `resolveApiToken` (Task 3); `guardApi`, `parseAuthProps`, `AuthProps` (Task 4).
- Produces:
  - `type ApiEnv = { Bindings: Env; Variables: { auth: AuthProps } }`
  - `requireAuth: MiddlewareHandler<ApiEnv>`: `parseAuthProps(c.executionCtx.props)`; `null` → `unauthorized(adminOrigin(c.env))`; else `c.set('auth', props)`.
  - `apiError(code: string, message: string, status: ContentfulStatusCode): Response` → JSON `{ "error": { "code", "message" } }` with `Cache-Control: no-store`. `ErrorSchema` (zod-openapi) for route definitions.
  - `createApiApp(): OpenAPIHono<ApiEnv>`: `new OpenAPIHono<ApiEnv>({ defaultHook })` `.basePath('/api')`, `requireAuth` on `*`, `defaultHook` turning a zod failure into `apiError('invalid_request', <first issue message>, 400)`, `notFound` → `apiError('not_found', 'No such API route.', 404)`, `onError` → `console.error('api error', err instanceof Error ? err.name : 'unknown')` and `apiError('internal_error', 'Something went wrong.', 500)`; then calls `registerMeRoutes(app)` (and, from Task 8, `registerTokenRoutes(app)`). **Seam for #4:** each resource module exports `register<Resource>Routes(app: OpenAPIHono<ApiEnv>): void` defining routes with `createRoute` (paths relative to `/api`) and reading `c.var.auth.accountId`; `createApiApp()` calls it.
  - `registerMeRoutes(app)`: `GET /me` → `200 { "accountId", "via" }` (schema `MeSchema`).
  - `mcpPlaceholder: { fetch(): Response }` → `501` JSON-RPC `{ "jsonrpc": "2.0", "error": { "code": -32601, "message": "MCP tools are not available yet." }, "id": null }`. **Seam for #6:** replace it in `apiHandlers['/mcp']` with the Agents SDK handler; tools read `parseAuthProps(getMcpAuthContext().props)`.
  - `createWebApp(): Hono<{ Bindings: Env }>` with only `notFound` → `404` JSON `{ "error": { "code": "not_found", "message": "Not found." } }` for now (Tasks 7 and 9 add routes).
  - `buildProvider(origin: string): OAuthProvider<Env>` with exactly: `apiHandlers: { '/api': guardApi(createApiApp()), '/mcp': guardApi(mcpPlaceholder) }`; `defaultHandler: { fetch: (req, env, ctx) => web.fetch(req, env, ctx) }`; `authorizeEndpoint: '/authorize'`; `tokenEndpoint: '/oauth/token'`; `clientRegistrationEndpoint: '/oauth/register'`; `scopesSupported: ['admin']`; `requiredScopes: ['admin']`; `resourceMetadata: { resource: origin, resource_name: 'Slingshot admin API and MCP server' }`; `clientIdMetadataDocumentEnabled: true`; `resolveExternalToken` → `resolveApiToken(env.DB, token, new Date())`, `null` passes through, a hit returns `{ props: { v: 1, via: 'api_token', accountId, tokenId }, audience: origin }`; `onError: ({ status, code, internal }) => { console.warn('oauth error', { status, code, category: internal.category, reason: internal.reason }); }`. Default TTLs (access 1 h, refresh 30 days, DCR clients 90 days).
  - `src/index.ts` default export `{ fetch(request, env, ctx) }`: `adminOrigin(env)` (a `ConfigError` → `500` text `The admin Worker is not configured. Set CLOUDFLARE_WORKER_ADMIN_HOSTNAME.` and `console.error('admin hostname not configured')`); a request whose `new URL(request.url).host` differs from the hostname → `421` text `Misdirected Request`; else the memoized provider for that origin (module-level `Map<string, OAuthProvider<Env>>`) handles it.

- [ ] **Step 1: Write the failing tests** (`test/provider.test.ts` and a rewritten `test/index.test.ts`, all through `exports.default.fetch`, origin `https://example.test`):
  - `index.test.ts`: `GET https://other.test/` → `421`; a direct call of the default export's `fetch` with `{ ...env, CLOUDFLARE_WORKER_ADMIN_HOSTNAME: '' }` → `500` with the text above; `GET https://example.test/nope` → `404` `not_found`.
  - `GET /.well-known/oauth-authorization-server` → `200`; `issuer` `https://example.test`; `authorization_endpoint` `https://example.test/authorize`; `token_endpoint` `https://example.test/oauth/token`; `registration_endpoint` `https://example.test/oauth/register`; `scopes_supported` `['admin']`; `code_challenge_methods_supported` contains `S256`; `client_id_metadata_document_supported` is `true`.
  - `GET /.well-known/oauth-protected-resource` → `200`; `resource` `https://example.test`; `authorization_servers` `['https://example.test']`; `scopes_supported` `['admin']`.
  - `POST /oauth/register` with `{ "redirect_uris": ["https://client.example/cb"], "client_name": "Test", "token_endpoint_auth_method": "none" }` → `201` with a `client_id`.
  - `GET /mcp` and `GET /api/me` without a token → `401`, `WWW-Authenticate` contains `resource_metadata="https://example.test/.well-known/oauth-protected-resource"`.
  - API token path: `createApiToken(env.DB, DEFAULT_ACCOUNT_ID, 'cli', new Date())` (insert the default account first) → `GET /api/me` with `Authorization: Bearer <token>` → `200 { accountId: DEFAULT_ACCOUNT_ID, via: 'api_token' }`; after `revokeApiToken` → `401`; `Bearer slt_` + 43 × `A` (unknown) → `401`; `Bearer garbage` → `401`; `POST /mcp` with the valid token → `501` JSON-RPC body above.
  - `GET /api/nope` with a valid token → `404` `not_found`.
  - `requireAuth` without props: `createApiApp().fetch(new Request('https://example.test/api/me'), env, createExecutionContext())` → `401`.
  - `onError` logging: an invalid token request leaves a `console.warn` whose text contains `invalid_token` and not the presented token (use `captureLogs`).
- [ ] **Step 2: Run** `npm test -w packages/admin`. Expected: FAIL.
- [ ] **Step 3: Implement** the modules above. In `api/app.ts`, define the `GET /me` route with `createRoute({ method: 'get', path: '/me', responses: { 200: …MeSchema, 401: …ErrorSchema } })`.
- [ ] **Step 4: Run** `npm run typecheck && npm run test:coverage -w packages/admin`. Expected: PASS at 100%.
- [ ] **Step 5: Commit** `feat(admin): serve OAuth and protect the API`, `related #3`.

### Task 7: Consent page, provider redirects and callbacks

**Files:**
- Create: `packages/admin/src/web/html.ts`, `packages/admin/src/web/consent.ts`, `packages/admin/src/web/sign-in.ts`, `packages/admin/test/helpers/oauth.ts`, `packages/admin/test/sign-in.test.ts`, `packages/admin/test/web.test.ts`
- Modify: `packages/admin/src/web/app.ts`

**Interfaces:**
- Consumes: Task 2 (`adminOrigin`, `parseAllowList`, `ConfigError`), Task 4 (`ensureIdentity`, `oauthApi`), Task 5 (`pkcePair`, `randomToken`, `githubAuthorizeUrl`, `githubIdentity`, `microsoftAuthorizeUrl`, `microsoftIdentity`, `UpstreamError`), Task 6 (`createWebApp`).
- Produces:
  - `escapeHtml(s: string): string` (replaces `& < > " '` with `&#<code>;`)
  - `PAGE_HEADERS`: `Content-Type: text/html; charset=utf-8`, `Cache-Control: no-store`, `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`
  - `htmlPage(title: string, bodyHtml: string, status: number, extra?: Headers): Response` (title escaped by the function; body is trusted HTML the caller built with `escapeHtml`)
  - `consentPage(d: ConsentDescription, handle: string): string`: client name, "Published by <domain>" for a CIMD client or "This app registered itself; its name is not verified.", the redirect host, a loopback warning when `redirectIsLoopback`, the scope list, a `<form method="post" action="/authorize">` with `<input type="hidden" name="handle" value="…">` and three buttons: `name="provider" value="github"` ("Continue with GitHub"), `name="provider" value="microsoft"` ("Continue with Microsoft"), `name="decision" value="deny"` ("Deny"). Every client-supplied value through `escapeHtml`.
  - `authorizeErrorResponse(error: unknown, headers?: Headers): Response | null`: `AuthorizationError` with `redirectTo` → `302` to it; `AuthorizationError` without → `htmlPage('Sign-in failed', <escaped description> + ' Start signing in again from your app.', 400)`; `CimdFetchError` → `400` page "This app could not be verified."; anything else → `null` (caller rethrows → `500`).
  - Upstream state data: `type UpstreamData = { provider: 'github' | 'microsoft'; verifier: string; nonce: string }`.
  - Routes added in `createWebApp()` (from `src/web/sign-in.ts`):
    - `GET /authorize`: `parseAuthRequest` → `describeConsent` → `beginConsent` → `200` consent page; response headers are `consent.headers` with `PAGE_HEADERS` set over them.
    - `POST /authorize`: read form `handle`, `provider`, `decision`. `decision === 'deny'` → `denyConsent(req, handle)` → `302` to `redirectTo` with its headers. `provider` not `github` or `microsoft` → `400` page "Choose GitHub or Microsoft." (before any helper call). Else `approveConsent(req, handle, { scope: ['admin'] })`, `pkcePair()`, `nonce = randomToken()`, `beginUpstream(approved.request, { data: { provider, verifier, nonce }, headers: approved.headers })`, `302` to `githubAuthorizeUrl(…)` or `microsoftAuthorizeUrl(…)` with `redirectUri` `${origin}/oauth/callback/<provider>` and the returned headers.
    - `GET /oauth/callback/:provider` (`github` | `microsoft`; anything else falls to `404`): `finishUpstream<UpstreamData>(req)`; all responses below carry its `headers` (they clear the state cookie). `data.provider !== :provider` → `400` page "This sign-in does not match the provider that answered." A `error` query parameter → `302` to `authorizationErrorRedirect(original, 'access_denied', 'Sign-in was cancelled or failed at the provider.')`. No `code` → `400` page. `githubIdentity`/`microsoftIdentity` throwing `UpstreamError` → `302` to `authorizationErrorRedirect(original, 'access_denied', 'Sign-in with <GitHub|Microsoft> failed.')`. `parseAllowList` `ConfigError` → `500` page "This instance's sign-in allow-list is invalid. Check CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES." and `console.error('allow-list invalid')`. Identity not allowed → `403` page "This account is not allowed to sign in." showing `<code>${escapeHtml(identity.key)}</code>` and "To allow it, add this value to CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES and redeploy." (no `identity` row written). Allowed → `ensureIdentity` → `completeAuthorization({ request: original, userId: identityId, metadata: {}, scope: ['admin'], props: { v: 1, via: 'oauth', accountId, identityId, identityKey: identity.key } })` → `302` to `redirectTo`.
    - `app.onError`: `authorizeErrorResponse(err)` when non-null, else `console.error('web error', err instanceof Error ? err.name : 'unknown')` and `500` page "Something went wrong."
  - Test helpers in `test/helpers/oauth.ts` (reused by Tasks 8–9 and issues #4/#6): `ORIGIN = 'https://example.test'`; `class CookieJar { store(res: Response): void; header(): string }` (reads `res.headers.getSetCookie()`, drops a cookie set with `Max-Age=0`); `registerClient(name?: string): Promise<{ clientId: string; redirectUri: string }>`; `clientPkce(): Promise<{ verifier: string; challenge: string }>`; `startSignIn(jar, client, challenge): Promise<{ page: string; handle: string; res: Response }>` (`GET /authorize?response_type=code&client_id&redirect_uri&state=client-state&code_challenge&code_challenge_method=S256&scope=admin&resource=https://example.test`); `chooseProvider(jar, handle, provider): Promise<{ res: Response; state: string }>`; `signInWithGitHub(githubId: number): Promise<{ accessToken: string; refreshToken: string }>` and `signInWithMicrosoft(tid: string, oid: string): Promise<{ accessToken: string; refreshToken: string }>` (each mocks the provider with `mockFetch`, walks register → authorize → choose → callback → `POST /oauth/token` with `grant_type=authorization_code`, `code`, `client_id`, `redirect_uri`, `code_verifier`).

- [ ] **Step 1: Write the failing tests.** `test/sign-in.test.ts` (all via `exports.default.fetch`):
  - GitHub happy path: `signInWithGitHub(1001)` → access token works on `GET /api/me` → `{ accountId: DEFAULT_ACCOUNT_ID, via: 'oauth' }`; the provider redirect `Location` starts with `https://github.com/login/oauth/authorize?` and has `redirect_uri=https://example.test/oauth/callback/github` and `code_challenge_method=S256`; the callback `302`s to `https://client.example/cb?code=…&state=client-state`.
  - Microsoft happy paths: `signInWithMicrosoft(MSA_TENANT, MSA_OID)` and `signInWithMicrosoft(WORK_TENANT, WORK_OID)` → `/api/me` `200`; the provider `Location` starts with `https://login.microsoftonline.com/common/oauth2/v2.0/authorize?` and has `scope=openid profile`, a `nonce`, `prompt=select_account`.
  - Refused: GitHub id `2002` → callback `403`, body contains `github:2002`, no `identity` row with subject `2002`.
  - Deny button → `302` to `https://client.example/cb?error=access_denied…&state=client-state`.
  - Provider returned `?error=access_denied&state=…` → `302` to the client with `error=access_denied`.
  - GitHub token endpoint answers `{ "error": "bad_verification_code" }` → `302` to the client with `error=access_denied`.
  - Callback without the state cookie (fresh `CookieJar`) → `400` page; callback replayed after success → `400`.
  - State from a GitHub flow sent to `/oauth/callback/microsoft` → `400` "does not match".
  - `POST /authorize` with `provider=gitlab` → `400`; with an unknown handle → `400` page.
  - `GET /authorize?client_id=unknown…` → `400` page (no redirect); a registered client with an unregistered `redirect_uri` → `400` page (never redirected to the unregistered URI); a registered client with `response_type=token` → `302` to its registered redirect URI with `error=unsupported_response_type` (if the library renders this one locally, assert its `400` instead and say so in the task report).
  - Logs: wrap the GitHub happy path in `captureLogs()`; the text contains none of the access token, refresh token, GitHub code (`gh-code-1`), the mocked GitHub token (`gho_x`), the PKCE verifiers, or `test-github-secret`.
  - Env-override cases: walk register → authorize → choose provider through `exports.default.fetch`, then send the callback request through the default export imported from `../src/index` as `worker.fetch(callbackRequest, { ...env, <override> }, createExecutionContext())` (same `OAUTH_KV`, so the state is found):
    - `CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES: 'github:x'` → `500` page naming the setting.
    - `DB` replaced by `{ batch: () => Promise.reject(new Error('boom')) }` on an allowed GitHub sign-in → `500` page "Something went wrong." and a `console.error` containing `web error`.
- `test/web.test.ts` (unit):
  - `escapeHtml(`<script>"x"&'y'</script>`)` contains no `<`, `>`, `"`, `'`, and no raw `&` other than entity starts.
  - Registering a client named `<script>alert(1)</script>` and opening `/authorize` → the page contains `&#60;script&#62;` and not `<script>alert`, and the response has `Content-Security-Policy` containing `frame-ancestors 'none'` and `X-Frame-Options: DENY`.
  - `consentPage` with `redirectIsLoopback: true` contains the loopback warning; with `clientDomain: 'app.example'` contains `Published by`.
  - `authorizeErrorResponse(new AuthorizationError('invalid_request', { description: 'bad <x>', redirectUri: 'https://c.example/cb', state: 's' }))` → `302`; without `redirectUri` → `400` with `bad &#60;x&#62;`; `new CimdFetchError('https://c.example/meta', new Error('x'))` → `400`; `new Error('x')` → `null`.
- [ ] **Step 2: Run** `npm test -w packages/admin`. Expected: FAIL.
- [ ] **Step 3: Implement** `html.ts`, `consent.ts`, `sign-in.ts`, register the routes in `createWebApp()`, and write the helpers.
- [ ] **Step 4: Run** `npm run typecheck && npm run test:coverage -w packages/admin`. Expected: PASS at 100%.
- [ ] **Step 5: Commit** `feat(admin): sign in with GitHub and Microsoft`, `related #3`.

### Task 8: Token management API

**Files:**
- Create: `packages/admin/src/api/tokens.ts`, `packages/admin/test/api-tokens.test.ts`
- Modify: `packages/admin/src/api/app.ts`

**Interfaces:**
- Consumes: `createApiToken`, `listApiTokens`, `revokeApiToken` (Task 3); `ApiEnv`, `apiError`, `ErrorSchema` (Task 6); test helpers (Tasks 5, 7).
- Produces: `registerTokenRoutes(app: OpenAPIHono<ApiEnv>): void` with zod schemas `TokenSchema` (`id` uuid, `name`, `createdAt`, `lastUsedAt` nullable, `revokedAt` nullable), `CreateTokenBodySchema` (`{ name: z.string().trim().min(1).max(100) }`), `CreatedTokenSchema` (`id`, `name`, `createdAt`, `token`):
  - `POST /tokens` → `201` `CreatedTokenSchema`, header `Cache-Control: no-store`
  - `GET /tokens` → `200 { "tokens": TokenSchema[] }` (the caller's account only)
  - `DELETE /tokens/{id}` (`id` uuid) → `204`; not in the caller's account → `404` `apiError('not_found', 'No such token.', 404)`; already revoked → `204`
  - Each route declares `401` and `400` (`ErrorSchema`) responses, so issue #4's OpenAPI extension follows the same pattern. MCP (#6) calls the same Task 3 store functions for its token tools.

- [ ] **Step 1: Write the failing tests** (bearer from `signInWithGitHub(1001)` for the OAuth path and from `createApiToken` for the API-token path):
  - OAuth token: `POST /api/tokens {"name":"cli"}` → `201`, `token` matches `API_TOKEN_PATTERN`, `Cache-Control: no-store`; that token then works on `GET /api/me` (`via: 'api_token'`).
  - `GET /api/tokens` → contains the token's summary; the response text does not contain the token or its hash; `lastUsedAt` is set after the token was used.
  - `DELETE /api/tokens/<id>` → `204`; the token now gets `401` on `/api/me`; listing shows `revokedAt`; deleting again → `204`.
  - another account's token id (insert an account and token directly) → `404`; its token never appears in the list; a random uuid → `404`; `DELETE /api/tokens/not-a-uuid` → `400` `invalid_request`.
  - `POST` with `{}`, `{"name":"   "}`, a 101-char name, or a non-JSON body → `400` `invalid_request`.
  - An API token can create and revoke tokens too (`via: 'api_token'` caller).
  - Logs: `captureLogs()` around create + use + revoke contains neither the token nor its hash.
- [ ] **Step 2: Run** `npm test -w packages/admin -- test/api-tokens.test.ts`. Expected: FAIL (`404`).
- [ ] **Step 3: Implement** `registerTokenRoutes` and call it from `createApiApp()`.
- [ ] **Step 4: Run** `npm run typecheck && npm run test:coverage -w packages/admin`. Expected: PASS at 100%.
- [ ] **Step 5: Commit** `feat(admin): add API token management routes`, `related #3`.

### Task 9: Server card, api-catalog and OpenAPI

**Files:**
- Create: `packages/admin/src/discovery.ts`, `packages/admin/test/discovery.test.ts`
- Modify: `packages/admin/src/web/app.ts`

**Interfaces:**
- Consumes: `adminOrigin` (Task 2), `createApiApp` (Task 6, with Task 8 routes); from core (issue #2) `apiCatalog`, `API_CATALOG_CONTENT_TYPE`, `ADMIN_PATHS`.
- Produces:
  - `PRODUCT_VERSION`: `import { version } from '../../../package.json'` (the root release unit's version; if `tsc` rejects the named import, use the default import and read `.version`).
  - The admin's `/.well-known/api-catalog` body is core's `apiCatalog(env.CLOUDFLARE_WORKER_ADMIN_HOSTNAME)`, the same document the shortlink domains serve; no admin copy of it.
  - `serverCard(origin: string): object` → exactly `{ serverInfo: { name: 'slingshot', title: 'Slingshot', version: PRODUCT_VERSION }, description: 'Manages Slingshot shortlinks. Sign-in is limited to identities on the instance allow-list.', endpoint: \`${origin}/mcp\`, transport: { type: 'streamable-http', endpoint: \`${origin}/mcp\` }, remotes: [{ type: 'streamable-http', url: \`${origin}/mcp\` }], capabilities: { tools: {} }, authentication: { required: true, schemes: ['oauth2'], protectedResourceMetadata: \`${origin}/.well-known/oauth-protected-resource\` }, documentation: 'https://github.com/andrewconnell/slingshot#readme' }`
  - `openApiDocument(origin: string): OpenAPIObject` → `createApiApp().getOpenAPI31Document({ openapi: '3.1.0', info: { title: 'Slingshot admin API', version: PRODUCT_VERSION }, servers: [{ url: origin }], security: [{ oauth2: ['admin'] }, { apiToken: [] }] })` after registering components `securitySchemes.oauth2` (`type: 'oauth2'`, `flows.authorizationCode` with `authorizationUrl: \`${origin}/authorize\``, `tokenUrl: \`${origin}/oauth/token\``, `scopes: { admin: 'Full access to the account' }`) and `securitySchemes.apiToken` (`type: 'http'`, `scheme: 'bearer'`, `description: 'API token from POST /api/tokens'`). Build a fresh app per call so registrations do not accumulate.
  - Web routes, each `GET` (Hono answers `HEAD`), with `Access-Control-Allow-Origin: *` and `Cache-Control: public, max-age=300` (hono `cors({ origin: '*', allowMethods: ['GET', 'HEAD', 'OPTIONS'] })` on these three paths, so `OPTIONS` → `204`):
    - `ADMIN_PATHS.mcpServerCard` → `application/json`
    - `/.well-known/api-catalog` → `Content-Type: ${API_CATALOG_CONTENT_TYPE}`, plus `Link: <${origin}/.well-known/api-catalog>; rel="api-catalog"`
    - `ADMIN_PATHS.openapi` → `application/json`

- [ ] **Step 1: Write the failing tests:**
  - each path → `200`, the content types above, `access-control-allow-origin: *`; `HEAD` → `200` with no body; `OPTIONS` with `Origin: https://agent.example` and `Access-Control-Request-Method: GET` → `204`.
  - server card equals `serverCard('https://example.test')` and its `version` equals the root `package.json` version.
  - api-catalog equals `apiCatalog('example.test')` from core; every `anchor`'s `service-desc` `href` answers `200` on the admin Worker, and its `anchor` paths are the ones this Worker protects (`/api` and `/mcp` answer `401` without a token): no advertised document or endpoint 404s.
  - OpenAPI: `openapi` `3.1.0`; `paths` has `/api/me` (`get`), `/api/tokens` (`get`, `post`), `/api/tokens/{id}` (`delete`); `components.securitySchemes` has `oauth2` with `authorizationUrl` `https://example.test/authorize` and `apiToken`; two calls return equal documents.
  - The provider's own `/.well-known/oauth-authorization-server` and `/.well-known/oauth-protected-resource` still answer `200` (unchanged by the web routes).
- [ ] **Step 2: Run** `npm test -w packages/admin -- test/discovery.test.ts`. Expected: FAIL (`404`).
- [ ] **Step 3: Implement** `src/discovery.ts` and the routes.
- [ ] **Step 4: Run** `npm run typecheck && npm run test:coverage -w packages/admin`. Expected: PASS at 100%.
- [ ] **Step 5: Commit** `feat(admin): serve server card, api-catalog, OpenAPI`, `related #3`.

### Task 10: Instance settings and the admin deploy workflow

**Files:**
- Create: `.github/workflows/deploy-slingshot-admin.yml`
- Modify: `scripts/settings-names/convention.mts`, `scripts/settings-names/convention.test.mts`, `docs/ci-naming-conventions.md`, `.github/settings-names.json`, `.github/workflows/actions.lock` (regenerated), `docs/build-code-release.md` (§4 and §6 lines about the admin deploy only)

**Interfaces:**
- Consumes: `check-pending-release` (inputs `unit`, `before`, `force`; output `deploy`); `scripts/fill-instance-ids.mts` with `OAUTH_KV` support (Task 1); `deploy-slingshot-redirect.yml` (issue #2) as the shape to copy; the settings #2 registered.
- Produces: the workflow below and six new registry entries (skip any that already exist with the same name and kind):

```json
{ "name": "CLOUDFLARE_KV_OAUTH_NAMESPACE_ID", "kind": "var" },
{ "name": "CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES", "kind": "var" },
{ "name": "OAUTH_GITHUB_CLIENT_ID", "kind": "var" },
{ "name": "OAUTH_GITHUB_CLIENT_SECRET", "kind": "secret", "source": "GitHub > Settings > Developer settings > OAuth Apps > the Slingshot app > Generate a new client secret" },
{ "name": "OAUTH_MICROSOFT_CLIENT_ID", "kind": "var" },
{ "name": "OAUTH_MICROSOFT_CLIENT_SECRET", "kind": "secret", "source": "Microsoft Entra admin center > App registrations > the Slingshot app > Certificates & secrets > New client secret" }
```

- [ ] **Step 1: Convention test first.** In `scripts/settings-names/convention.test.mts`, replace the Apple test with: `OAUTH_GITHUB_CLIENT_ID`, `OAUTH_MICROSOFT_CLIENT_ID`, `OAUTH_MICROSOFT_CLIENT_SECRET` pass; `OAUTH_APPLE_TEAM_ID` and `OAUTH_APPLE_KEY_ID` fail with `/OAUTH_<PROVIDER>/`. Add `CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES` and `CLOUDFLARE_KV_OAUTH_NAMESPACE_ID` to "conforming names pass".
- [ ] **Step 2: Run** `node --test scripts/settings-names/convention.test.mts`. Expected: FAIL (`TEAM_ID` still allowed).
- [ ] **Step 3: Implement the convention change.** In `convention.mts` the OAuth regex becomes `^OAUTH_[A-Z0-9]+_(?:CLIENT_ID|CLIENT_SECRET)$`, its message `R3 OAuth names are OAUTH_<PROVIDER>_CLIENT_ID or OAUTH_<PROVIDER>_CLIENT_SECRET`, and the Apple comment goes. In `docs/ci-naming-conventions.md` R3, delete "plus `_TEAM_ID` and `_KEY_ID` for a provider whose client secret the service signs itself", and change the last sentence to "A runtime setting of a deployed service is a vendor resource attribute: `CLOUDFLARE_WORKER_ADMIN_<SETTING>` (`CLOUDFLARE_WORKER_ADMIN_HOSTNAME`)." Then `grep -rn "TEAM_ID\|KEY_ID" scripts docs .github` prints nothing.
- [ ] **Step 4: Write the workflow** `deploy-slingshot-admin.yml` by copying `deploy-slingshot-redirect.yml` and changing only:
  - `name: Deploy slingshot-admin`; job `name: Deploy slingshot-admin`; keep `if: vars.CI_DEPLOY_ENABLED == 'true'`, the checkout (`fetch-depth: 0`, `filter: blob:none # zizmor: ignore[artipacked]`), inline `actions/setup-node` without a cache, the gate step and its `force` expression, `npm ci`, `concurrency` (`cancel-in-progress: false`), `timeout-minutes`, top-level `permissions: contents: read` and `defaults.run.shell: bash`.
  - `on.push.paths`: `packages/admin/**`, `packages/core/**`, `package.json`, `package-lock.json`, `scripts/fill-instance-ids.mts`, `.github/workflows/deploy-slingshot-admin.yml`, then `'!**/*.md'` last.
  - Steps after `npm ci`, each with `if: steps.gate.outputs.deploy == 'true'`:
    1. "Check instance settings": `env:` maps `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_D1_DATABASE_ID`, `CLOUDFLARE_KV_LINKS_NAMESPACE_ID`, `CLOUDFLARE_KV_OAUTH_NAMESPACE_ID`, `CLOUDFLARE_WORKER_ADMIN_HOSTNAME`, `CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES`, `OAUTH_GITHUB_CLIENT_ID`, `OAUTH_MICROSOFT_CLIENT_ID` from `vars` and `CLOUDFLARE_API_TOKEN`, `OAUTH_GITHUB_CLIENT_SECRET`, `OAUTH_MICROSOFT_CLIENT_SECRET` from `secrets`, each under its own name; the script loops over the names with `${!name}` and prints `::error::<NAME> is not set` for each empty one, then exits 1 if any was (names only, never values).
    1. "Fill instance ids into wrangler.toml": env `CLOUDFLARE_D1_DATABASE_ID`, `CLOUDFLARE_KV_LINKS_NAMESPACE_ID`, `CLOUDFLARE_KV_OAUTH_NAMESPACE_ID`; `node scripts/fill-instance-ids.mts packages/admin/wrangler.toml`.
    1. "Write Worker secrets file": env the two `OAUTH_*_CLIENT_SECRET` secrets; `umask 077` then `jq -n --arg gh "$OAUTH_GITHUB_CLIENT_SECRET" --arg ms "$OAUTH_MICROSOFT_CLIENT_SECRET" '{OAUTH_GITHUB_CLIENT_SECRET: $gh, OAUTH_MICROSOFT_CLIENT_SECRET: $ms}' > "$RUNNER_TEMP/admin-secrets.json"`.
    1. "Apply D1 migrations": `working-directory: packages/admin`, env `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`; `npx wrangler d1 migrations apply DB --remote`. Comment: migrations from `packages/core/migrations` (the config's `migrations_dir`) run before the deploy, so new code never meets an old schema; this workflow is the only place they run.
    1. "Deploy the Worker": `working-directory: packages/admin`, env `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_WORKER_ADMIN_HOSTNAME`, `CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES`, `OAUTH_GITHUB_CLIENT_ID`, `OAUTH_MICROSOFT_CLIENT_ID`; `npx wrangler deploy --var "CLOUDFLARE_WORKER_ADMIN_HOSTNAME:$CLOUDFLARE_WORKER_ADMIN_HOSTNAME" --var "CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES:$CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES" --var "OAUTH_GITHUB_CLIENT_ID:$OAUTH_GITHUB_CLIENT_ID" --var "OAUTH_MICROSOFT_CLIENT_ID:$OAUTH_MICROSOFT_CLIENT_ID" --secrets-file "$RUNNER_TEMP/admin-secrets.json"`. Comment: Wrangler splits `--var` at the first `:` only, so the allow-list's colons survive; no `--domain`, the operator attaches the hostname as a Custom Domain.
    1. "Remove secrets file": `if: always()`, `rm -f "$RUNNER_TEMP/admin-secrets.json"`.
  - No `lock-local-deps` job unless the workflow calls a composite action with remote refs (the gate action has none).
- [ ] **Step 5: Run** `npm run test:scripts`. Expected: FAIL in `settings-names` (the six new names are unregistered).
- [ ] **Step 6: Register** the six entries in `.github/settings-names.json`. If #2's `CLOUDFLARE_API_TOKEN` `source` does not already say the admin deploy needs D1 Edit, add that.
- [ ] **Step 7: Lock:** `npm run actions:lock`, then `npm run actions:lock:verify` (exit 0).
- [ ] **Step 8: Docs.** `docs/build-code-release.md` §4: the `admin` row's status `active`; every sentence that says the admin deploy or D1 migrations arrive with issue #4 now names this workflow; add the six settings to #2's settings table (name, kind, what it is); say the admin deploy applies D1 migrations first and attaches no domain. §6 Runbook: a "Bootstrap the admin Worker" line pointing to `packages/admin/README.md` → "Deploy your instance", and the force example `gh workflow run deploy-slingshot-admin.yml -f force=true` beside the redirect one.
- [ ] **Step 9: Verify:** `npm run typecheck:scripts && npm run test:scripts && npm run lint:workflows && npm run lint:workflows:security && npm run actions:lock:verify`, and the local-action path check from `CLAUDE.md` prints only `OK` lines. Expected: all pass. If zizmor reports a medium-or-higher finding, fix it as the finding says; suppress only inline with a reason, and report any suppression.
- [ ] **Step 10: Commit** `ci: deploy the admin Worker behind the gate` (bullets: oauth setting names limited to client id and secret; six instance settings; migrations before deploy), `related #3`.

### Task 11: Docs and whole-issue verification

**Files:**
- Modify: `packages/admin/README.md`, `README.md` (status/feature line only if it lists what works), `CLAUDE.md` (only if a command or structure line changed), `.claude/rules/WORKERS.md` (add the secrets-file and `--var` rule), `docs/adrs/README.md` and a new ADR only if approved (Step 2)

- [ ] **Step 1: `packages/admin/README.md`**, in `repo-docs` style (terse, tables, `1.` lists, no wrapping):
  - What the Worker serves: a table of every path (`/authorize`, `/oauth/token`, `/oauth/register`, `/oauth/callback/{github,microsoft}`, `/.well-known/oauth-authorization-server`, `/.well-known/oauth-protected-resource`, `/.well-known/mcp/server-card.json`, `/.well-known/api-catalog`, `/openapi.json`, `/api/*`, `/mcp`) with auth required yes/no.
  - Sign-in: GitHub and Microsoft (personal and any work tenant), the allow-list format with an example, how to find your own identity key (sign in once; the refusal page shows it), what removal from the allow-list does.
  - API tokens: create, list, revoke with `curl` examples against `https://links.example.com`; shown once; SHA-256 at rest and why no slow hash is needed.
  - **Auth seam for contributors**: `AuthProps`, `guardApi`, `requireAuth`/`c.var.auth`, `register<Resource>Routes(app)` for REST routes, `apiHandlers['/mcp']` and `parseAuthProps(getMcpAuthContext().props)` for MCP, and the test helpers (`signInWithGitHub`, `createApiToken`, `mockFetch`, `captureLogs`).
  - **Deploy your instance**: create the D1 database and two KV namespaces (dashboard or `wrangler d1 create` / `wrangler kv namespace create`, run by the operator); create a GitHub OAuth app (callback `https://<admin host>/oauth/callback/github`) and a Microsoft Entra app registration (supported account types: any organizational directory and personal Microsoft accounts; web redirect URI `https://<admin host>/oauth/callback/microsoft`; a client secret); set every setting from Task 10 (and issue #2: `CI_DEPLOY_ENABLED=true`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_D1_DATABASE_ID`, `CLOUDFLARE_KV_LINKS_NAMESPACE_ID`, `CLOUDFLARE_WORKER_ADMIN_HOSTNAME`) with `gh variable set` / `gh secret set`; run `deploy-slingshot-admin.yml`; then attach the admin hostname to `slingshot-admin` as a Workers Custom Domain in the dashboard (the deploy never attaches domains). The Worker never holds a Cloudflare API token; only the deploy workflow does.
  - Remove the "every request answers 501" sentence.
  - `.claude/rules/WORKERS.md`: instance values reach a Worker only through `wrangler deploy --var` (non-secret) and `--secrets-file` (secret) in its deploy workflow, never through `wrangler.toml` or `wrangler secret put`; the admin Worker never gets a Cloudflare API token.
- [ ] **Step 2: ADR check** (`.claude/rules/ADR.md`): list candidates for the controller to confirm with Andrew before writing; the expected one is **0010 Admin sign-in: one Worker as OAuth server, upstream GitHub and Microsoft, allow-list as configuration, hashed API tokens** (Decisions 2, 3, 8, 12, 13). Write it from `0000-adr-template.md`, Status Accepted, link the PR not the plan, and add it to `docs/adrs/README.md`, only if approved.
- [ ] **Step 3: Full verification from a clean clone** of this branch in a throwaway directory (the session scratchpad): `git clone --branch issue-003-admin-sign-in <worktree path> <scratch>/slingshot-003 && cd <scratch>/slingshot-003 && npm ci && npm run typecheck && npm test && npm run test:coverage -w packages/admin && npm run typecheck:scripts && npm run test:scripts && npm run lint:workflows && npm run lint:workflows:security && npm run actions:lock:verify && node scripts/no-committed-ids.mts`. Expected: every command exits 0; admin coverage 100/100/100/100.
- [ ] **Step 4: Spec check:** confirm each acceptance criterion of issue #3 maps to a passing test: DCR (Task 6), GitHub and Microsoft MSA plus work tenant (Task 7), allow-list refusal (Tasks 4, 7), token create/list/revoke and hash at rest (Tasks 3, 8), the four discovery documents (Tasks 6, 9), no Cloudflare token (Task 1).
- [ ] **Step 5: Commit** `docs(admin): document sign-in, tokens, deploy` with footer `closes #3`.
