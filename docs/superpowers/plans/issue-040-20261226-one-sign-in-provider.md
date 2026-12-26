# One Sign-In Provider Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The admin Worker deploys and works with GitHub only, Microsoft only, or both.

**Architecture:** One new module, `src/web/providers.ts`, decides which providers are configured: a provider counts only when its client id and client secret are both non-empty. The consent page, `POST /authorize` and the callbacks all ask that module. The deploy workflow checks the pairs, and leaves an unset client secret out of the Worker's secrets file.

**Tech Stack:** TypeScript, Hono, `@cloudflare/workers-oauth-provider` 1.4.2, Vitest in the Workers pool, bash and `jq` in GitHub Actions, `node --test`.

**Spec:** [issue #40](https://github.com/andrewconnell/slingshot/issues/40), and "Product work this needs" in the [product site design](https://github.com/andrewconnell/slingshot/blob/issue-038-product-site/docs/superpowers/specs/issue-038-20261226-product-site-design.md).

## Global Constraints

- An instance with both providers behaves exactly as it does today, including every message.
- No setting value is ever printed, by the Worker or the workflow. Names only.
- TypeScript only. Never run `wrangler deploy`, `wrangler secret` or any `--remote` command.
- `packages/admin` coverage thresholds are 100% for statements, branches, functions and lines.
- Prose is one unwrapped line per paragraph. Ordered lists number every item `1.`.
- Commits: Conventional Commits, title of 50 characters or fewer, lowercase bullets, `related #40`, then `Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>`.
- PR title: `feat(admin): require only one sign-in provider`. It releases a minor version.

## Review Focus

1. A provider with an id but no secret (or the reverse) reaches the Worker: it is not offered and cannot start a sign-in. Task 1.
1. No provider is configured: `/authorize` answers a clear `500` and writes nothing to KV. Task 1.
1. A provider is turned off while someone is signed in with it: their session keeps working until their allow-list entry is removed. Task 1 pins it; Task 3 documents it.
1. The first deploy of a new Worker with one provider: Wrangler rejects a missing secret that `wrangler.toml` lists as required. Task 2.
1. A provider is turned off after a deploy that had both: its old client secret stays on the Worker, so the empty client id alone must disable it. Task 1 (same test as the first line) and Task 3.

---

### Task 1: The Worker offers only configured providers

**Files:**
- Create: `packages/admin/src/web/providers.ts`, `packages/admin/src/env.d.ts`
- Modify: `packages/admin/src/web/consent.ts`, `packages/admin/src/web/sign-in.ts`, `packages/admin/wrangler.toml` (`[secrets]`), `packages/admin/worker-configuration.d.ts` (generated)
- Test: `packages/admin/test/providers.test.ts` (new), `packages/admin/test/web.test.ts`, `packages/admin/test/sign-in.test.ts`

**Interfaces:**
- Produces, from `src/web/providers.ts`:
  - `type Provider = 'github' | 'microsoft'`
  - `const PROVIDERS: readonly Provider[]` in the order GitHub, Microsoft
  - `const PROVIDER_NAME: Record<Provider, string>`
  - `function isProvider(value: unknown): value is Provider`
  - `type ProviderCredentials = { clientId: string; clientSecret: string }`
  - `function providerCredentials(env: Env, provider: Provider): ProviderCredentials | null`
  - `function configuredProviders(env: Env): readonly Provider[]`
- Changes: `consentPage(d: ConsentDescription, handle: string, providers: readonly Provider[]): string`

- [ ] **Step 1: Make the client secrets optional to Wrangler.** In `wrangler.toml`, remove `OAUTH_GITHUB_CLIENT_SECRET` and `OAUTH_MICROSOFT_CLIENT_SECRET` from `[secrets] required`, and add this comment above the list:

```toml
# The OAuth client secrets are not listed: one sign-in provider is
# enough, and Wrangler refuses a first deploy when a required secret is
# missing. The deploy workflow checks that each provider is complete.
```

Create `packages/admin/src/env.d.ts`:

```ts
// Secrets that may be absent, so wrangler.toml does not list them as
// required and `wrangler types` does not generate them.
// Both the global Env and Cloudflare.Env extend this generated base.
interface __BaseEnv_Env {
  OAUTH_GITHUB_CLIENT_SECRET?: string;
  OAUTH_MICROSOFT_CLIENT_SECRET?: string;
}
```

Run: `npm ci && npm run types -w packages/admin && npm run types:check -w packages/admin`
Expected: exit 0, and `worker-configuration.d.ts` no longer names either client secret.

- [ ] **Step 2: Write the failing tests for the module** in `test/providers.test.ts`, with `env` from `cloudflare:workers`:

```ts
it('lists both when both are complete', () => {
  expect(configuredProviders(env)).toEqual(['github', 'microsoft']);
});
it.each([
  ['the GitHub id is empty', { OAUTH_GITHUB_CLIENT_ID: '' }, ['microsoft']],
  ['the GitHub secret is empty', { OAUTH_GITHUB_CLIENT_SECRET: '' }, ['microsoft']],
  ['the GitHub secret is absent', { OAUTH_GITHUB_CLIENT_SECRET: undefined }, ['microsoft']],
  ['the Microsoft id is empty', { OAUTH_MICROSOFT_CLIENT_ID: '' }, ['github']],
  ['the Microsoft secret is absent', { OAUTH_MICROSOFT_CLIENT_SECRET: undefined }, ['github']],
  ['neither has an id', { OAUTH_GITHUB_CLIENT_ID: '', OAUTH_MICROSOFT_CLIENT_ID: '' }, []],
])('when %s', (_label, overrides, expected) => {
  expect(configuredProviders({ ...env, ...overrides } as Env)).toEqual(expected);
});
it('returns the credentials of a complete provider and null otherwise', () => {
  expect(providerCredentials(env, 'github')).toEqual({
    clientId: 'test-github-client',
    clientSecret: 'test-github-secret',
  });
  expect(providerCredentials({ ...env, OAUTH_GITHUB_CLIENT_ID: '' }, 'github')).toBeNull();
});
```

- [ ] **Step 3: Write the failing consent page tests** in `web.test.ts`. Pass `['github', 'microsoft']` as the third argument in every existing `consentPage` call, then add:

```ts
it.each([
  ['github', 'Continue with GitHub', 'Continue with Microsoft'],
  ['microsoft', 'Continue with Microsoft', 'Continue with GitHub'],
] as const)('offers only %s when it is the only one', (provider, shown, hidden) => {
  const page = consentPage(DESCRIPTION, 'h', [provider]);
  expect(page).toContain(shown);
  expect(page).not.toContain(hidden);
});
```

- [ ] **Step 4: Write the failing sign-in tests** in `sign-in.test.ts`, in a new `describe('one provider')`. Use `const GITHUB_ONLY = { OAUTH_MICROSOFT_CLIENT_ID: '', OAUTH_MICROSOFT_CLIENT_SECRET: '' }`, its mirror `MICROSOFT_ONLY`, and the file's `fetchWithEnv`:

| Test | Assertions |
| --- | --- |
| `signs in with GitHub when only GitHub is configured` | the whole walk under `GITHUB_ONLY` with the default allow-list, which also holds `microsoft:` entries: the callback redirects to `https://client.example/cb` with a `code` |
| `signs in with Microsoft when only Microsoft is configured` | the mirror, under `MICROSOFT_ONLY` |
| `refuses to start the provider that is not configured` | `POST /authorize` with `provider: 'microsoft'` under `GITHUB_ONLY`: status `400`, no `Location`, body contains `Choose GitHub.` |
| `ignores a secret left over from a provider that was turned off` | same request with only `OAUTH_MICROSOFT_CLIENT_ID: ''` overridden: status `400` |
| `answers 404 at the callback of a provider that is not configured` | `callbackWithEnv(jar, 'microsoft', state, GITHUB_ONLY)`: status `404` |
| `answers 500 and stores nothing when no provider is configured` | `GET /authorize` with both ids empty: status `500`, body contains `No sign-in provider is configured.`, and the names from `env.OAUTH_KV.list()` are the same before and after the request |
| `keeps a session whose provider was turned off` | sign in with GitHub, then `GET /api/me` and a `refresh` under `MICROSOFT_ONLY`: both `200` |

- [ ] **Step 5: Run the tests to see them fail**

Run: `npm test -w packages/admin -- providers web sign-in`
Expected: FAIL, `providers.ts` does not exist.

- [ ] **Step 6: Implement.** Move `Provider`, `PROVIDERS`, `PROVIDER_NAME` and `isProvider` out of `sign-in.ts` into `providers.ts`, and add the two functions. Then:
  - `consentPage` renders one button per entry of `providers`, with the markup unchanged: `<button name="provider" value="github">Continue with GitHub</button>`.
  - `showConsent` checks `configuredProviders(c.env)` first. When it is empty, it logs `console.error('no sign-in provider configured')` and returns `htmlPage('Sign-in unavailable', '<p>No sign-in provider is configured. Set the client id and client secret of GitHub or Microsoft, and deploy again.</p>', 500)`.
  - `answerConsent` answers the existing `400` page when the field is not a provider or its credentials are `null`. The text is `Choose ${names}.`, with the configured provider names joined by ` or `. With both configured this is today's `Choose GitHub or Microsoft.`.
  - `finishSignIn` returns `apiError('not_found', 'Not found.', 404)` before `finishUpstream` when the credentials are `null`, the same answer as an unknown provider.
  - The authorize URLs and `upstreamIdentity` take the client id and secret from those credentials instead of reading `env`.

- [ ] **Step 7: Run the package's checks**

Run: `npm run typecheck -w packages/admin && npm run test:coverage -w packages/admin`
Expected: all tests pass, coverage 100%.

- [ ] **Step 8: Commit** as `feat(admin): offer only configured providers`.

### Task 2: The deploy accepts one complete provider

**Files:**
- Modify: `.github/workflows/deploy-slingshot-admin.yml` ("Check instance settings", "Write Worker secrets file"), `.github/settings-names.json`
- Test: `scripts/deploy-admin-workflow.test.mts`

**Interfaces:**
- Consumes: the rule from Task 1 that an empty client id or secret means "not configured".

- [ ] **Step 1: Write failing tests that run the two steps' own scripts.** Add `runStep(name: string, env: Record<string, string>)`, which finds the step by name and runs its `run` text with `spawnSync('bash', ['-eo', 'pipefail', '-c', run], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' })`. Build `SETTINGS` from the check step's own `env` keys, each set to `x`.

| Test | Env | Expected |
| --- | --- | --- |
| `both providers` | `SETTINGS` | exit 0 |
| `GitHub only` | both Microsoft settings `''` | exit 0 |
| `Microsoft only` | both GitHub settings `''` | exit 0 |
| `no provider` | all four `''` | exit 1, stdout has `::error::No sign-in provider is configured. Set OAUTH_GITHUB_CLIENT_ID and OAUTH_GITHUB_CLIENT_SECRET, or OAUTH_MICROSOFT_CLIENT_ID and OAUTH_MICROSOFT_CLIENT_SECRET` |
| `half a provider`, once for each of the four settings | that one `''` | exit 1, stdout has `::error::<NAME> is not set, but the other half of that provider is` and no `No sign-in provider is configured` |
| `another setting missing` | `CLOUDFLARE_ACCOUNT_ID: ''` | exit 1, stdout has `::error::CLOUDFLARE_ACCOUNT_ID is not set` |
| `no provider and another setting missing` | all four `''` and `CLOUDFLARE_ACCOUNT_ID: ''` | exit 1, stdout has both the `CLOUDFLARE_ACCOUNT_ID is not set` error and the `No sign-in provider is configured.` error |
| `secrets file, both` | the four `SECRET_KEYS` set to `x`, `RUNNER_TEMP` a temp directory | `admin-secret-values.json` has exactly the four keys |
| `secrets file, GitHub only` | `OAUTH_MICROSOFT_CLIENT_SECRET: ''` | the file has no `OAUTH_MICROSOFT_CLIENT_SECRET` key |

- [ ] **Step 2: Run them to see them fail**

Run: `npm run test:scripts`
Expected: FAIL for the one-provider, no-provider, half-provider and GitHub-only secrets file cases.

- [ ] **Step 3: Change the check step.** Take the four `OAUTH_*` names out of the loop, then after it:

```bash
          providers=0
          half=0
          for provider in GITHUB MICROSOFT; do
            id="OAUTH_${provider}_CLIENT_ID"
            secret="OAUTH_${provider}_CLIENT_SECRET"
            if [[ -n "${!id}" && -n "${!secret}" ]]; then
              providers=$((providers + 1))
            elif [[ -n "${!id}${!secret}" ]]; then
              [[ -z "${!id}" ]] && unset_name="$id" || unset_name="$secret"
              echo "::error::$unset_name is not set, but the other half of that provider is"
              half=1
              missing=1
            fi
          done
          if [[ "$providers" -eq 0 && "$half" -eq 0 ]]; then
            echo "::error::No sign-in provider is configured. Set OAUTH_GITHUB_CLIENT_ID and OAUTH_GITHUB_CLIENT_SECRET, or OAUTH_MICROSOFT_CLIENT_ID and OAUTH_MICROSOFT_CLIENT_SECRET"
            missing=1
          fi
          exit "$missing"
```

- [ ] **Step 4: Leave empty values out of the secrets file.** Change the end of the `jq` program from `}'` to `} | with_entries(select(.value != ""))'`. Update the `secretsFileFromEnvOnly` check's program regex and the `jq -n 'env'` mutation to match the new ending. The empty `--var "OAUTH_MICROSOFT_CLIENT_ID:"` stays: Wrangler 4.173.1 reads it as an empty string, which is what `wrangler.toml` already holds.

- [ ] **Step 5: Mark the four `OAUTH_*` entries** in `settings-names.json` `"optional": true`, and start each `source` with `needed for GitHub sign-in; ` or `needed for Microsoft sign-in; `.

- [ ] **Step 6: Run the repo checks**

Run: `npm run typecheck:scripts && npm run test:scripts && npm run lint:workflows && npm run lint:workflows:security`
Expected: all pass.

- [ ] **Step 7: Commit** as `ci: deploy admin with one sign-in provider`.

### Task 3: Docs

**Files:**
- Modify: `packages/admin/README.md` ("What the Worker serves", "Sign in", "Removing an identity", "Deploy your instance"), `docs/build-code-release.md` (settings table), `docs/ci-naming-conventions.md` (`optional` row)

- [ ] **Step 1: Update the text.** State each of these once, where a reader needs it:
  - One provider is enough. Each needs both its client id and its client secret, and the deploy fails when neither is complete or one is half set.
  - The GitHub app and Entra app steps become "do one or both", with GitHub first.
  - The secrets table says which provider each `OAUTH_*` row belongs to, and to leave the other provider's rows unset.
  - The rate limiting rule keeps both callback paths; an unused one is harmless.
  - To turn a provider off, delete both of its GitHub secrets and deploy. Its old client secret stays on the Worker, unused, until deleted in the Cloudflare dashboard. Sessions already signed in through it continue until their allow-list entry is removed.
  - The `optional` row covers a setting the workflow allows to stay unset.

- [ ] **Step 2: Check the links and the guards**

Run: `npm run test:scripts && git diff --check`
Expected: pass, no output from `git diff --check`.

- [ ] **Step 3: Commit** as `docs(admin): one sign-in provider is enough`.

## Hand-off

- [ ] Propose one ADR change to Andrew, and write it only if they agree: amend ADR 0013, whose trade-offs say the operator registers both apps.
- [ ] Open the PR against `main` with `closes #40`. Under `## After merge`: merge the standing release PR, then confirm that the existing instance, which has both providers, still signs in.
