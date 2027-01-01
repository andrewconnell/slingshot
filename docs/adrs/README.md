# ADR Index & Summary

> **Purpose**: Quick reference for locating Architecture Decision Records without reading every document.

Architecture decisions for Slingshot. Use the [template](0000-adr-template.md) for new records. Name files `####-description.md`, all lowercase, dashes between words. Next number is the highest existing plus one.

---

## Architecture

| ADR | Title | Status | Keywords |
| --- | --- | --- | --- |
| [0001](0001-cloudflare-only-architecture.md) | Cloudflare-only architecture: two Workers, D1 source of truth, KV read-through cache | Accepted | redirect Worker, admin Worker, D1, KV, Analytics Engine, no containers, no Azure |
| [0010](0010-kv-link-records-are-a-versioned-disposable-cache.md) | KV link records are a disposable cache with a versioned shape | Proposed | `v`, unknown `v` is a miss, never rewrite an unservable record, `LINK_KV_TTL_SECONDS`, reader support ships first, expand/contract D1 columns |
| [0011](0011-shortlink-hostnames-are-custom-domains-outside-wrangler-config.md) | Shortlink hostnames are Workers Custom Domains attached outside Wrangler config | Proposed | Custom Domains, no `routes`, `workers_dev = false`, CLI attaches, verify at first cutover |
| [0014](0014-admin-writes-go-through-services-with-kv-write-through-and-reconcile.md) | Admin writes go through services: one D1 batch with `change_log` and a write guard, awaited KV write-through, delayed reconcile | Proposed | `change_log`, `updated_at` guard, write token, write-through, write-back race, reconcile, `waitUntil`, `href`, `toISOString` |
| [0016](0016-short-io-migration-runs-through-an-archived-idempotent-cli.md) | The short.io migration runs through an archived, idempotent CLI | Accepted | `inventory`, `shortioId`, archive, probe, checkpoint, `displayPath`, breakdowns-only, skipped features |
| [0017](0017-cutover-verification-through-a-redirect-verify-hostname.md) | Cutover verification through a redirect verify hostname | Accepted | `x-slingshot-host`, verify hostname, `verify-expected.json`, Custom Domain, rollback, `no-store` |
| [0019](0019-the-mcp-server-is-a-stateless-agents-sdk-handler.md) | The MCP server is a stateless Agents SDK handler behind the OAuth provider | Accepted | `createMcpHandler`, no Durable Object, no session, `McpAgent` deprecated, `guardApi`, `no-store`, `ToolRegistrar`, `MCP_REGISTRARS` |
| [0020](0020-bulk-changes-are-stored-dry-run-plans.md) | Bulk changes are stored dry-run plans confirmed by id and digest | Accepted | `bulk_plan`, dry run, `planId`, digest, 100 links, 15 minutes, single-use claim, `expectUpdatedAt`, `batch_id`, plan items union, nullable refused `linkId` |
| [0021](0021-mcp-apps-are-self-contained-views-served-by-the-admin-worker.md) | MCP Apps are self-contained views served by the admin Worker | Accepted | `ui://`, `text/html;profile=mcp-app`, `_meta.ui`, AppBridge, esbuild, `views.gen.ts`, happy-dom, no network, escaping `html` tag |
| [0022](0022-csv-bulk-edit-format-and-apply.md) | CSV bulk edit format and apply | Accepted | RFC 4180, BOM, formula guard, `updated_at`, `stale`, `bulk_plan`, limits, `too_many_changes`, `too_many_fetches` |
| [0023](0023-agent-discovery-documents-are-one-ai-catalog-built-in-core.md) | Agent discovery documents are one AI Catalog built in core | Accepted | `ai-catalog.json`, `ard.json`, AI Catalog v0.9, `urn:air`, `representativeQueries`, `application/json`, CORS, one document |
| [0024](0024-dns-aid-records-are-written-by-domain-attach-after-their-documents-answer-200.md) | DNS-AID records are written by domain attach after their documents answer 200 | Accepted | `_index`, `_mcp`, `_catalog`, SVCB, `alpn`/`port` only, TTL 3600, conflict refuses, 12 × 10 s, DNSSEC warns, DoH `AD`, RFC 3597 |
| [0026](0026-the-nightly-roll-up-replaces-each-day-from-analytics-engine.md) | The nightly roll-up replaces each UTC day from Analytics Engine | Accepted | `SUM(_sample_interval)`, replace per day, 3-day lookback, 80 days, `too_many_rows`, `human`, `argMax`, `edge` rows, `not_found_daily`, `json_each` |
| [0027](0027-link-health-is-checked-hourly-in-batches.md) | Link health is checked hourly in batches of 100, under the outbound fetch policy | Accepted | `15 * * * *`, 100 links, 20 hours, 6 in flight, `followHops`, health statuses, `dns_error`, no `updated_at` bump, Workers Paid |

## Build & release

| ADR | Title | Status | Keywords |
| --- | --- | --- | --- |
| [0002](0002-one-release-unit-for-the-product.md) | One release unit for the product | Accepted | release-please manifest mode, component `slingshot`, `slingshot@x.y.z`, GitHub App token, not per-package |
| [0003](0003-release-gated-deploys.md) | Release-gated deploys: nothing pending a version bump reaches production | Accepted | version field changed, pending bump, missing tag, `force` dispatch, release commit |
| [0006](0006-tests-gate-prs-not-deploys.md) | Tests gate pull requests, not deploys | Accepted | `test-packages.yml`, coverage, required check, release commit |
| [0029](0029-forks-run-release-tags-only.md) | Forks run release tags only | Accepted | fork, `slingshot@x.y.z` tag, fast-forward, no `force`, `CI_RELEASE_PLEASE_APP_CLIENT_ID`, `docs/setup.md` |
| [0030](0030-the-agent-runbook-is-built-from-the-setup-guide.md) | The agent runbook is built from the setup guide | Accepted | `llms.txt`, `docs/setup.md`, include blocks, `scripts/doc-includes.mts`, unknown or unused block fails the build |
| [0031](0031-the-product-site-publishes-without-a-release-gate.md) | The product site publishes without a release gate | Accepted | `site-pages.yml`, GitHub Pages, `CI_SITE_DEPLOY_ENABLED`, switch not a gate, exception to 0003 |
| [0032](0032-workers-are-built-and-deployed-with-the-cloudflare-cli.md) | Workers are built and deployed with the Cloudflare CLI | Accepted | `cf build`, `cf deploy --prebuilt`, `cloudflare.config.ts`, Vite, instance values from the environment |

## Product site

| ADR | Title | Status | Keywords |
| --- | --- | --- | --- |
| [0033](0033-the-site-uses-the-shared-consent-script.md) | The product site uses andrewconnell.com's shared consent script | Accepted | cookie banner, on until a no, `consent.js`, GA4, Clarity, App Insights, repository variables, `SITE_ANALYTICS`, forks |
| [0034](0034-response-headers-come-from-a-shared-worker.md) | The product site's response headers come from a shared Worker | Accepted | GitHub Pages, Cloudflare, content policy, nonce, markdown on request, `Accept`, rollback, certificate |

## Conventions

| ADR | Title | Status | Keywords |
| --- | --- | --- | --- |
| [0004](0004-superpowers-plans-never-reach-main.md) | Superpowers plans never reach `main` | Accepted | plans, specs, `/squash-merge`, link the PR |
| [0005](0005-repository-code-is-typescript-only.md) | Repository code is TypeScript only | Accepted | `.mts`, Node type stripping, `erasableSyntaxOnly`, `typescript-only.mts` guard |
| [0009](0009-naming-conventions.md) | Naming: folder, npm package, Worker and workflow | Accepted | `packages/<name>`, `@andrewconnell/slingshot-<name>`, `slingshot-<name>`, `deploy-slingshot-<name>.yml`, migrations, slug rules |

## Security

| ADR | Title | Status | Keywords |
| --- | --- | --- | --- |
| [0007](0007-least-privilege-workflows-and-zizmor.md) | Workflows get least privilege per job, and zizmor gates every change | Accepted | `permissions`, `persist-credentials`, `env:` indirection, zizmor, App token scopes |
| [0008](0008-workflow-dependencies-are-locked-in-actions-lock.md) | Workflow dependencies are locked in `actions.lock`, beside the SHA pins | Accepted | `actions.lock`, `gh actions-lock`, `--no-narrow`, `lock-local-deps`, SHA pins |
| [0012](0012-no-invocation-logs-on-either-worker.md) | No persisted invocation logs on either Worker | Proposed | `invocation_logs = false`, traces off, OAuth codes, client IP, user agent, application logs, OpenTelemetry logs, destinations |
| [0013](0013-admin-sign-in-is-an-oauth-server-with-an-allow-list.md) | Admin sign-in: one Worker as OAuth server, upstream GitHub and Microsoft, allow-list as a Worker secret, hashed API tokens | Proposed | `OAuthProvider`, DCR, CIMD, GitHub, Microsoft `tid`/`oid`, allow-list secret, `tokenExchangeCallback`, `slt_` tokens, SHA-256 |
| [0015](0015-outbound-opengraph-fetching-policy.md) | Outbound OpenGraph fetching policy | Proposed | SSRF, `global_fetch_strictly_public`, manual redirects, `HTMLRewriter`, 256 KiB, 5 s, embedded IPv4, DNS residual, preview image, 512 KiB, data URL, `followHops` |
| [0018](0018-cli-ships-as-an-esbuild-bundle-published-by-oidc-on-release.md) | The CLI ships as an esbuild bundle published by OIDC on release events only | Accepted | esbuild, trusted publishing, OIDC, provenance, `--ignore-scripts`, tag on `main` |
| [0025](0025-the-admin-worker-holds-an-analytics-read-token.md) | The admin Worker holds one Cloudflare API token, limited to Account Analytics Read | Accepted | `CLOUDFLARE_WORKER_ADMIN_ANALYTICS_TOKEN`, Account Analytics Read, Analytics Engine SQL API, no edit rights, `CLOUDFLARE_ACCOUNT_ID` var |
| [0028](0028-the-cli-signs-in-as-an-oauth-client-and-stores-its-session.md) | The CLI signs in as an OAuth client and stores its session in a private file | Accepted | `slingshot login`, PKCE, loopback redirect, `credentials.json`, `0600`, refresh, `SLINGSHOT_API_TOKEN` wins, no API token, no keychain |

---

## References

- Design: [`docs/superpowers/specs/issue-1066-20261212-slingshot-shortlinks-design.md`](../superpowers/specs/issue-1066-20261212-slingshot-shortlinks-design.md)
- Release process: [`docs/build-code-release.md`](../build-code-release.md)
- ADR rules: [`.claude/rules/ADR.md`](../../.claude/rules/ADR.md)
