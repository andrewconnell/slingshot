# Slingshot Login Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `slingshot login` signs a person in through the browser, and every command that needs a Slingshot API token then works without one.

**Architecture:** The CLI becomes an ordinary OAuth client of the admin Worker: it registers itself, opens `/authorize` with PKCE, and receives the code on a temporary `127.0.0.1` listener. It keeps the access and refresh tokens in a file only the user can read, and refreshes them as needed. The Worker's code does not change. `SLINGSHOT_API_TOKEN` still wins when set.

**Tech Stack:** TypeScript, Node.js built-ins only (`node:http`, `node:crypto`, `node:child_process`, `node:fs`), Vitest, esbuild.

**Spec:** [issue #39](https://github.com/andrewconnell/slingshot/issues/39), and "Product work this needs" in the [product site design](https://github.com/andrewconnell/slingshot/blob/issue-038-product-site/docs/superpowers/specs/issue-038-20261226-product-site-design.md).

## Decision this plan makes

The CLI stores an OAuth session, not a new `slt_` API token. A session ends when the person is taken off the allow-list and after 30 days. An API token would do neither, and would be one more long-lived secret to find and revoke. The cost is token refresh code in the CLI.

## Global Constraints

- The CLI keeps no runtime dependencies (ADR 0018).
- No token, code or verifier is ever printed, logged, put in an error or passed as a command-line argument. The authorize URL may be printed: it holds only the state and the PKCE challenge.
- Stored credentials are readable only by the current user: directory mode `0700`, file mode `0600`.
- `SLINGSHOT_API_TOKEN` wins when set, and nothing then reads or refreshes a stored session.
- Commands never open a browser on their own. Only `login` does.
- `packages/cli` coverage thresholds are 100%. Tests use no network except `127.0.0.1`, through `node:http`.
- TypeScript only. Relative imports name the real `.ts` file.
- Prose is one unwrapped line per paragraph. Ordered lists number every item `1.`.
- Commits: Conventional Commits, title of 50 characters or fewer, lowercase bullets, `related #39`, then `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.
- PR title: `feat(cli): sign in with slingshot login`. It releases a minor version.

## Review Focus

1. An identity that is not on the allow-list: the Worker shows its refusal in the browser and never calls the CLI back, so the CLI must stop on its own and say what to check. Task 4.
1. An import that runs longer than the one-hour access token: it refreshes and carries on, and a `POST` refused with `401` is sent again only once. Task 3.
1. Two commands refreshing at the same time: the loser uses the session the winner stored instead of signing the person out. Task 3.
1. Another local program calls the listener with a wrong `state`: it gets a `400`, and the real sign-in still completes. Task 2.
1. A damaged or half-written credentials file: treated as not signed in, and `login` replaces it. Task 1.

## Files

| File | Responsibility |
| --- | --- |
| `packages/cli/src/slingshot/credentials.ts` | Where sessions are stored, one per admin origin |
| `packages/cli/src/slingshot/oauth.ts` | The OAuth requests to the admin Worker |
| `packages/cli/src/slingshot/callback.ts` | The one-use `127.0.0.1` listener |
| `packages/cli/src/slingshot/session.ts` | A valid access token from a stored session |
| `packages/cli/src/browser.ts` | Opening a URL on macOS, Windows and Linux |
| `packages/cli/src/commands/login.ts` | `login` and `logout` |

---

### Task 1: Store sessions

**Files:**
- Create: `packages/cli/src/slingshot/credentials.ts`
- Modify: `packages/cli/src/deps.ts`, `packages/cli/test/helpers/deps.ts`
- Test: `packages/cli/test/credentials.test.ts`, `packages/cli/test/deps.test.ts`

**Interfaces:**
- Produces:
  - `Deps.configDir: string`, and `configDir(env: Deps['env'], platform: NodeJS.Platform, home: string): string` in `deps.ts`. `testDeps()` gives each test a fresh temp directory.
  - `interface Session { clientId: string; accessToken: string; refreshToken: string; expiresAt: string }`, with `expiresAt` in ISO 8601
  - `credentialsPath(deps: Deps): string`, which is `<configDir>/credentials.json`
  - `readSession(deps: Deps, origin: string): Session | null`
  - `writeSession(deps: Deps, origin: string, session: Session): void`
  - `deleteSession(deps: Deps, origin: string): void`

- [ ] **Step 1: Write the failing tests**

| Test | Assertions |
| --- | --- |
| `configDir` | `XDG_CONFIG_HOME=/x` gives `/x/slingshot`; unset or blank on `darwin` and `linux` gives `<home>/.config/slingshot`; `win32` with `APPDATA` gives `<APPDATA>\slingshot`, and without it `<home>\.config\slingshot` (use `path.win32` and `path.posix` by platform) |
| `reads back what it wrote` | `readSession` equals the written session; another origin gives `null` |
| `keeps the other origins` | writing or deleting one origin leaves the other's session |
| `is private to the user` | after a write, `statSync(file).mode & 0o777` is `0o600` and the directory's is `0o700`; still true when the file existed with mode `0o644` (skip on `win32`) |
| `leaves no temp file` | `readdirSync(configDir)` is `['credentials.json']` |
| `treats a damaged file as signed out`, for `''`, `'{'`, `'[]'`, `'{"version":2,"sessions":{}}'` and a session with a missing or non-string field | `readSession` is `null`, and a `writeSession` afterwards works |
| `deleting when there is no file` | does nothing and creates nothing |
| `rethrows a read error that is not a missing file` | `credentials.json` is a directory: `readSession` throws |

- [ ] **Step 2: Run them to see them fail**

Run: `npm ci && npm test -w packages/cli -- credentials deps`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement.** The file is `{ "version": 1, "sessions": { "<origin>": Session } }`. The functions are synchronous, because `slingshotFromEnv` is. Write to a temp file in the same directory, created with mode `0o600`, then rename it over the old one. Read a session with `Object.hasOwn`, never by plain lookup.

- [ ] **Step 4: Run the tests again.** Same command. Expected: PASS.

- [ ] **Step 5: Commit** as `feat(cli): store sign-in sessions privately`.

### Task 2: The OAuth requests and the callback listener

**Files:**
- Create: `packages/cli/src/slingshot/oauth.ts`, `packages/cli/src/slingshot/callback.ts`
- Modify: `packages/admin/test/helpers/oauth.ts` (`registerClient(name?: string, redirectUri = CLIENT_REDIRECT_URI)`)
- Test: `packages/cli/test/oauth.test.ts`, `packages/cli/test/callback.test.ts`, `packages/admin/test/sign-in.test.ts`

**Interfaces:**
- Consumes: `Session` from Task 1; `fetchJson` and `sendWithRetry` from `src/http.ts`.
- Produces, from `oauth.ts`:
  - `const REGISTERED_REDIRECT = 'http://127.0.0.1/callback'`
  - `registerClient(deps: Deps, origin: string): Promise<string>`, the client id
  - `createPkce(): { verifier: string; challenge: string }`
  - `authorizeUrl(origin: string, p: { clientId: string; redirectUri: string; state: string; challenge: string }): string`
  - `exchangeCode(deps: Deps, origin: string, p: { clientId: string; redirectUri: string; code: string; verifier: string }): Promise<Session>`
  - `refreshSession(deps: Deps, origin: string, session: Session): Promise<Session>`
  - `revokeSession(deps: Deps, origin: string, session: Session): Promise<void>`
  - `class OAuthRequestError extends Error { readonly code: string }`
- Produces, from `callback.ts`:
  - `startCallback(opts: { state: string; issuer: string; timeoutMs: number }): Promise<Callback>`
  - `interface Callback { redirectUri: string; code: Promise<string>; close(): Promise<void> }`
  - `class CallbackError extends Error { readonly reason: 'denied' | 'timeout' }`

- [ ] **Step 1: Pin the Worker's side.** Add `describe('command-line client')` to the admin `sign-in.test.ts`. These pass without changing the Worker; if one fails, stop, because the design depends on it.

| Test | Assertions |
| --- | --- |
| `signs in through a loopback port it did not register` | register `http://127.0.0.1/callback`, run the walk with `redirectUri: 'http://127.0.0.1:53123/callback'`: the final redirect goes to that port, has `iss` equal to `ORIGIN`, and the code exchanges for a token that `getMe` accepts |
| `ends the session when its refresh token is revoked` | `POST /oauth/token` with `token`, `token_type_hint=refresh_token` and `client_id`: status `200`; then `getMe` is `401` and `refresh` is `400` |

Run: `npm test -w packages/admin -- sign-in`
Expected: PASS.

- [ ] **Step 2: Write the failing `oauth.ts` tests** with `fakeFetch` and origin `https://links.example.com`:

| Test | Assertions |
| --- | --- |
| `registers a public client` | `POST /oauth/register` with JSON `{ client_name: 'Slingshot CLI', redirect_uris: [REGISTERED_REDIRECT], token_endpoint_auth_method: 'none' }`; a `201` gives the client id |
| `builds the authorize URL` | path `/authorize`; parameters exactly `response_type=code`, `client_id`, `redirect_uri`, `state`, `code_challenge`, `code_challenge_method=S256`, `scope=admin`, `resource=<origin>` |
| `makes a PKCE pair` | verifier matches `/^[A-Za-z0-9_-]{43}$/`; challenge is its SHA-256 in base64url; two calls differ |
| `exchanges a code` | form body has `grant_type=authorization_code`, `code`, `client_id`, `redirect_uri`, `code_verifier`; `expires_in: 3600` at the fixed clock gives `expiresAt: '2026-12-12T01:00:00.000Z'` |
| `sends the code once` | a `500` rejects after one call |
| `refreshes` | form body has `grant_type=refresh_token`, `refresh_token`, `client_id`; the new session keeps the client id and takes the new refresh token |
| `reports an OAuth error by its code` | `400 {"error":"invalid_grant","error_description":"x"}` rejects with `OAuthRequestError`, `code: 'invalid_grant'` |
| `refuses an answer of the wrong shape` | a `200` without `refresh_token` or with a non-numeric `expires_in` rejects with `The API sent an answer in an unexpected shape.` |
| `revokes` | form body has `token`, `token_type_hint=refresh_token`, `client_id`; an empty `200` resolves, a `400` rejects |
| `never puts a token in an error` | for every rejection above, the message contains none of the codes, verifiers or tokens sent |

- [ ] **Step 3: Write the failing `callback.ts` tests**, calling the listener with `node:http`:

| Test | Assertions |
| --- | --- |
| `returns the code` | `GET <redirectUri>?code=c&state=s&iss=<issuer>` answers `200` with `You are signed in. You can close this tab.`, and `code` resolves to `c` |
| `listens on 127.0.0.1 only` | `redirectUri` matches `/^http:\/\/127\.0\.0\.1:\d+\/callback$/` |
| `ignores a request that is not ours`, for a wrong `state`, no `state`, a wrong `iss`, no `code` | answers `400`, and a correct request afterwards still resolves |
| `answers 404 for another path and 405 for another method` | and a correct request afterwards still resolves |
| `reports a denial` | `error=access_denied` with the right `state` and `iss` answers `200` with `Sign-in was cancelled. You can close this tab.`, and `code` rejects with reason `denied` |
| `never echoes the query` | with `error_description=<b>x</b>`, the page does not contain `<b>` |
| `times out` | `timeoutMs: 20` rejects with reason `timeout` |
| `close frees the port` | after `close()`, a request fails to connect |

- [ ] **Step 4: Run them to see them fail**

Run: `npm test -w packages/cli -- oauth callback`
Expected: FAIL, modules not found.

- [ ] **Step 5: Implement both modules.** Every OAuth request sets `redirect: 'error'`, so a redirect can never carry a code or token to another host. `exchangeCode` uses `{ maxAttempts: 1, retryOn403: false }`; the others use 3 attempts, which is safe for a refresh because the Worker accepts the previous refresh token until the new one is used. Compare `state` with `timingSafeEqual`. Pages are fixed text with `Cache-Control: no-store` and `Connection: close`. `close()` also calls `closeAllConnections()`, so an open browser connection cannot keep the process alive. Attach a no-op `catch` to `code` so a rejection before it is awaited does not crash Node.

- [ ] **Step 6: Run both packages' tests**

Run: `npm test -w packages/cli -- oauth callback && npm test -w packages/admin -- sign-in`
Expected: PASS.

- [ ] **Step 7: Commit** as `feat(cli): add the OAuth client and callback`.

### Task 3: Commands use the stored session

**Files:**
- Create: `packages/cli/src/slingshot/session.ts`
- Modify: `packages/cli/src/slingshot/client.ts`, `packages/cli/src/commands/whoami.ts`, `packages/cli/src/commands/domain-attach.ts`
- Test: `packages/cli/test/session.test.ts`, `packages/cli/test/slingshot-client.test.ts`, `packages/cli/test/whoami.test.ts`, `packages/cli/test/domain-attach.test.ts`

**Interfaces:**
- Consumes: Task 1's `readSession`, `writeSession`, `deleteSession`; Task 2's `refreshSession`, `OAuthRequestError`.
- Produces:
  - `interface TokenSource { kind: 'token' | 'session'; get(): Promise<string>; renew(rejected: string): Promise<string | null> }` in `session.ts`
  - `staticToken(token: string): TokenSource`, whose `renew` gives `null`
  - `sessionToken(deps: Deps, origin: string): TokenSource`
  - `SlingshotClient`'s constructor takes `token: TokenSource` instead of `token: string`, and exposes `readonly auth: 'token' | 'session'`
  - `hasSlingshotAuth(deps: Deps, apiUrlFlag: string | undefined): boolean` in `client.ts`

- [ ] **Step 1: Write the failing `session.ts` tests** (the fixed clock is `2026-12-12T00:00:00.000Z`):

| Test | Assertions |
| --- | --- |
| `uses a token with more than 60 seconds left` | `expiresAt` 61 seconds ahead: returned, no request |
| `refreshes one with 60 seconds or less` | new access token returned, new session stored |
| `refreshes once for calls made together` | two `get()` calls at once send one request |
| `renews a rejected token` | `renew(<current access token>)` refreshes even though it has not expired |
| `uses a session another command stored` | the file changes after the source was created: `renew(<old token>)` returns the stored token with no request |
| `recovers when another command refreshed first` | the refresh answers `invalid_grant`, and by then the file holds a different refresh token: returns the stored access token, and the session is kept |
| `ends a session the Worker refuses` | `invalid_grant` and an unchanged file: the session is deleted, and it rejects with `Your sign-in to https://links.example.com has ended. Run "slingshot login --api-url https://links.example.com" again.` |
| `keeps the session when the Worker cannot be reached` | a network failure rejects, and the session is still stored |
| `session removed meanwhile` | the file has no session: rejects with the same "has ended" message |

- [ ] **Step 2: Write the failing client and command tests**

| Test | Assertions |
| --- | --- |
| `the environment token wins` | token set and a session stored: the request carries the environment token, and a `401` is not retried |
| `uses the stored session` | no environment token: the request carries the session's access token |
| `sends a refused request again once`, for `me()`, `createLink()` and `exportCsv()` | `401` then `200`: succeeds, with two API calls and one refresh |
| `gives up after a second 401` | rejects with `ApiError` status `401`; two API calls |
| `needs a sign-in` | URL but no token or session: `UsageError` `Not signed in to https://links.example.com. Run "slingshot login --api-url https://links.example.com", or set SLINGSHOT_API_TOKEN.` This replaces the two tests that expect `Set SLINGSHOT_API_TOKEN in the environment.` |
| `needs a URL` | no token and no URL: `UsageError` `Pass --api-url or set SLINGSHOT_API_URL.` |
| `whoami reports a refused session` | `401` twice: stderr is `The API refused the sign-in (401). Run "slingshot login" again.`; the wording for `SLINGSHOT_API_TOKEN` does not change |
| `domain attach --verification-host checks with a session too` | a stored session and a hostname that is a Slingshot domain: refused, exit `1` |
| `domain attach --verification-host without any sign-in` | makes no Slingshot call, as today |

- [ ] **Step 3: Run them to see them fail**

Run: `npm test -w packages/cli`
Expected: FAIL in the new tests only.

- [ ] **Step 4: Implement.** Sending the bearer header and the one retry live in a single private method that both `send` and `exportCsv` use. A `401` means the Worker did not process the request, so repeating a `POST` is safe. `hasSlingshotAuth` is true when the environment token is set, or when a URL is given and it has a stored session; `domain attach` uses it in place of its own check. Existing tests that build `SlingshotClient` directly pass `staticToken('slt_test')`.

- [ ] **Step 5: Run the package's checks**

Run: `npm run typecheck -w packages/cli && npm run test:coverage -w packages/cli`
Expected: all pass, coverage 100%.

- [ ] **Step 6: Commit** as `feat(cli): use a stored sign-in session`.

### Task 4: `slingshot login` and `slingshot logout`

**Files:**
- Create: `packages/cli/src/browser.ts`, `packages/cli/src/commands/login.ts`
- Modify: `packages/cli/src/deps.ts`, `packages/cli/src/main.ts`, `packages/cli/test/helpers/deps.ts`, `packages/cli/README.md`, `packages/admin/README.md` ("API tokens")
- Test: `packages/cli/test/browser.test.ts`, `packages/cli/test/login.test.ts`, `packages/cli/test/main.test.ts`, `packages/cli/test/deps.test.ts`

**Interfaces:**
- Consumes: everything Tasks 1 to 3 produce.
- Produces:
  - `browserCommand(platform: NodeJS.Platform, url: string): { file: string; args: string[] }` and `openBrowser(url: string, platform?: NodeJS.Platform): Promise<boolean>` in `browser.ts`
  - `Deps.openBrowser(url: string): Promise<boolean>`. `testDeps()` resolves `false`.
  - `login(args: string[], deps: Deps, timeoutMs?: number): Promise<number>`, default `300000`, and `logout(args: string[], deps: Deps): Promise<number>`

- [ ] **Step 1: Write the failing tests.** In `login.test.ts`, `openBrowser` reads `redirect_uri` and `state` from the URL and calls the listener with `node:http`, as the browser would.

| Test | Assertions |
| --- | --- |
| `browserCommand` | `darwin`: `open <url>`; `win32`: `rundll32 url.dll,FileProtocolHandler <url>`; others: `xdg-open <url>` |
| `openBrowser` | with `spawn` mocked: `true` once the process starts, `false` when it emits `error`; never uses a shell |
| `signs in` | exit `0`; the session is stored; stdout ends with `Signed in to https://links.example.com as account acc-1 (via oauth).` |
| `prints the URL when no browser opens` | `openBrowser` gives `false`: stdout has `Open this URL to sign in:` and the URL |
| `--no-browser` | `openBrowser` is not called and the URL is printed |
| `replaces an earlier session` | the earlier session's refresh token is revoked after the new one is stored; if that request fails, the login still exits `0` |
| `says when the environment token wins` | with `SLINGSHOT_API_TOKEN` set, stderr has `SLINGSHOT_API_TOKEN is set, so commands use it instead of this sign-in.`, and the account check still uses the new session |
| `cancelled` | exit `1`, stderr `Sign-in was cancelled.`, nothing stored |
| `nobody comes back` | `timeoutMs: 20`: exit `1`, nothing stored, stderr `No sign-in arrived. If the browser said "Sign-in refused", add the identity it shows to CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES, deploy the admin Worker again, then run this command again.` |
| `always closes the listener` | after success, cancel, timeout and a failed exchange, the port refuses connections |
| `logout` | revokes, deletes, prints `Signed out of https://links.example.com.`, exit `0` |
| `logout when the Worker cannot be reached` | still deletes; exit `1`; stderr `Removed the sign-in from this computer, but could not end the session at https://links.example.com. It ends within 30 days.` |
| `logout with no session` | prints `Not signed in to https://links.example.com.`, exit `0`, no request |
| `prints no secret` | across every test here, stdout and stderr contain no access token, refresh token, code or verifier |
| `main` | `COMMANDS` has `login` and `logout`, and `USAGE` lists both |

- [ ] **Step 2: Run them to see them fail**

Run: `npm test -w packages/cli -- login browser main deps`
Expected: FAIL, modules not found.

- [ ] **Step 3: Implement.** Order in `login`: parse the options and URL, start the listener, register the client, open the browser, wait, exchange, store, revoke the earlier session, call `me()`. Close the listener in `finally`. Add these lines to `USAGE`, above `inventory`:

```text
  login           Sign in through the browser (--no-browser prints the URL)
  logout          End the sign-in and remove it from this computer
```

- [ ] **Step 4: Document both ways to authenticate** in `packages/cli/README.md`: a "Sign in" section after "Install and run", rows for `login` and `logout`, `SLINGSHOT_API_TOKEN` as the way for scripts and CI and the one that wins, where the credentials file is on each system, and that a session lasts at most 30 days. Say that the browser must run on the same computer as the CLI, so use an API token over SSH. Correct the sentences that say secrets come only from the environment, that the CLI writes only to the archive, and what a missing token exits with. In `packages/admin/README.md`, "API tokens" points people at `slingshot login` first.

- [ ] **Step 5: Run every check**

Run: `npm run typecheck && npm run test:coverage -w packages/cli && npm test -w packages/admin && npm run test:scripts && npm run build -w packages/cli && node packages/cli/dist/slingshot.mjs help`
Expected: all pass, coverage 100%, and the usage text lists `login` and `logout`.

- [ ] **Step 6: Commit** as `feat(cli): add login and logout`.

## Hand-off

- [ ] Propose one ADR to Andrew, and write it only if they agree: the CLI signs in as an OAuth client and keeps the session in a private file, rather than creating an API token or using the system keychain.
- [ ] Open the PR against `main` with `closes #39`. Under `## After merge`: merge the standing release PR, then Andrew runs `slingshot login`, `whoami` and `logout` once against their own instance. That is the first test with a real browser and provider.
