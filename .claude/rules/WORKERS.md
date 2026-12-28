# Cloudflare Workers

Rules for the Worker packages (`packages/redirect`, `packages/admin`) and their `wrangler.*` files. See ADR [0001](../../docs/adrs/0001-cloudflare-only-architecture.md) for why everything runs on Cloudflare.

## No instance values in `wrangler.*`

This repo is public. A `wrangler.*` file holds no account id, zone, route, hostname, or real D1 or KV id. Every such value is a placeholder (`PLACEHOLDER_SET_BY_BOOTSTRAP`) that CI substitutes at deploy time from repository variables and secrets. The `scripts/no-committed-ids.mts` guard fails the build when a tracked `packages/*/wrangler.*` file holds an `account_id`, a route, a `zone_name` or `zone_id`, or a D1 or KV id (preview ids included) that is not the placeholder. It does not scan other files and does not detect hostnames, so keep those out by review.

## Never deploy or mutate remotely from a local machine

- Never run `wrangler deploy` locally. Deploys run in CI after the release gate, and the `deny` list in `.claude/settings.json` blocks any command line containing `wrangler deploy`, `wrangler pages deploy`, `wrangler triggers deploy`, `wrangler versions deploy` or `upload`, `wrangler rollback`, `wrangler delete`, or `wrangler secret` / `wrangler versions secret` with `put`, `bulk` or `delete`, however it is launched (`npx`, `npm exec`). The patterns also deny harmless command lines that merely contain the text, such as a grep of the docs, and that is acceptable.
- The same rule covers `cf`, the Cloudflare CLI: never run `cf deploy`, or a `cf` command that changes a Worker, a D1 database or a KV namespace, locally. `cf` acts on the real account unless `--local` is given, so the `--remote` pattern does not catch it. The `deny` list names the deploy, delete, secret, version, D1 and KV write commands, both as `cf <command>` and as `cf@<version> <command>`. It leaves `cf d1 create` and `cf kv namespaces create` allowed, because the setup guide uses them. A global flag before the command (`cf --profile x deploy`) is not caught, so do not write one.
- No `package.json` defines a deploy or secret script (for example `npm run deploy`), because the deny list matches the command line and cannot see through a script.
- Never run a Wrangler command with `--remote` (D1 queries, migrations, KV writes). Mutations against real resources run in CI.
- Local work uses `--local` state and the Workers test pool.

## Instance values reach a Worker only through its deploy workflow

Never through a committed `wrangler.toml` or `wrangler secret put`. The deploy workflow supplies them, and on the GitHub side every instance value is a secret (`docs/ci-naming-conventions.md` R6).

- Short, non-sensitive values are plain vars: `wrangler.toml` declares each one empty under `[vars]`, and `scripts/fill-worker-vars.mts` fills it from the environment variable of the same name just before the deploy. Never pass one with `--var`. The script masks every value as a backstop. Wrangler prints each plain-text var in the public log truncated to its first 37 characters plus `...`, and GitHub's exact-value masking cannot hide a truncated value, so a value of 40 or more characters also gets a mask for its first 37 characters.
- Secrets, and any value whose prefix must not appear in the log (the admin allow-list), use `--secrets-file`. Write the file from `env` (never command-line arguments), for example with `jq` reading `env.<NAME>`, and remove it in an `if: always()` step.
- The admin Worker holds no Cloudflare API token that can change anything. Its only token is `CLOUDFLARE_WORKER_ADMIN_ANALYTICS_TOKEN` (Account Analytics Read) for the roll-up (ADR [0025](../../docs/adrs/0025-the-admin-worker-holds-an-analytics-read-token.md)). `CLOUDFLARE_API_TOKEN` exists only as a GitHub secret that Wrangler reads in the deploy workflows.

## Cron triggers use weekday names

In a cron expression, write weekdays by name (`SUN`, `MON`), never by number. Cloudflare numbers weekdays differently from standard cron, so `0` is ambiguous; names read the same everywhere. The admin `[triggers] crons` must match the `CRON_*` constants that `packages/admin/src/jobs/scheduled.ts` maps to jobs; `scripts/worker-crons.test.mts` checks both rules.

## No persisted invocation logs on either Worker

Neither Worker may persist invocation logs (Workers Logs `invocation_logs` stays `false` in both `wrangler.toml` files; application logs and OpenTelemetry export are fine). The admin Worker's requests carry OAuth authorization codes and tokens in query strings, and the redirect Worker's carry the client IP and full user agent in headers, so persisted invocation logs would store them. Keep logging in code explicit and free of request URLs, query strings, and headers. See ADR [0012](../../docs/adrs/0012-no-invocation-logs-on-either-worker.md).

OpenTelemetry export is logs only. Both `wrangler.toml` files set `enabled = true` under `[observability.logs]` and commit no `destinations`: the deploy workflows fill the destination name from the optional GitHub secret `CLOUDFLARE_OBSERVABILITY_LOGS_DESTINATION` with `scripts/fill-otel-destination.mts`, and leave export off when it is unset. Traces stay off (`[observability.traces] enabled = false`), because their spans record `url.full`, `url.query` and `user_agent.original`. `scripts/fill-otel-destination.test.mts` fails when either file loses `invocation_logs = false` or `[observability.traces] enabled = false`.

## D1 migrations are expand/contract for the redirect Worker

The redirect Worker reads D1 with an explicit column list (`LINK_SQL` and `DOMAIN_SQL` in `packages/core/src/d1.ts`) while the admin deploy applies the migrations, and both deploy from one release with no ordering. Never rename or drop a column those queries read in the same release that stops reading it: add the new column first, switch the readers in a release, and remove the old column in a later release. See ADR [0010](../../docs/adrs/0010-kv-link-records-are-a-versioned-disposable-cache.md).

## Link, domain and template writes go through the admin services

Only the services in `packages/admin/src/links/`, `src/domains/`, `src/templates/` and `src/tags/` write the `link`, `link_tag`, `tag`, `domain` and `template` tables. They keep KV, `change_log`, the delayed reconcile and the cross-row rules in step: for example, a domain's default template must be on that domain, which the services enforce and no trigger or foreign key does. MCP tools and CSV apply call these services, never raw SQL. MCP tools write links only through `createLink`, `updateLink` and `deleteLink`, the bulk confirm applies each row through `updateLink`, and `src/bulk/` itself writes only `bulk_plan`.

- Store every URL as `new URL(x).href` (the `HttpUrl` schema) and every date as `toISOString()` within the years 0000 to 9999 (the `IsoDateTime` schema or `toD1Time()`). Core's readers fail a record closed otherwise, so the redirect Worker would not serve it.
- Every link or domain update or delete keeps its awaited KV write and also schedules the delayed KV reconcile (`scheduleLinkReconcile` or `scheduleDomainReconcile`), which undoes a late redirect Worker write-back, except the health columns, which `src/links/health.ts` writes without a KV write, reconcile, `change_log` row or `updated_at` bump, because the KV record carries no health (ADR 0014 amendment). Only `src/service/kv-sync.ts` touches `env.LINKS`. See ADR [0014](../../docs/adrs/0014-admin-writes-go-through-services-with-kv-write-through-and-reconcile.md).

- `packages/admin/src/history/service.ts` is the only writer of `source = 'shortio'` rows in `click_daily` and `click_breakdown`. `packages/admin/src/rollup/service.ts` (the nightly roll-up) is the only writer of `source = 'edge'` rows and of `not_found_daily`, and never touches a `shortio` row; the history import never touches `edge` rows. See ADR [0026](../../docs/adrs/0026-the-nightly-roll-up-replaces-each-day-from-analytics-engine.md).
- `packages/admin/src/links/health.ts` is the only writer of the `link.health_*` columns outside `updateLink`, which resets them to `NULL` when the destination changes. See ADR [0027](../../docs/adrs/0027-link-health-is-checked-hourly-in-batches.md).

## The redirect verify hostname stays off outside cutovers

The redirect Worker's optional `CLOUDFLARE_WORKER_REDIRECT_VERIFY_HOSTNAME` is a GitHub secret that the deploy fills into `[vars]` only when it is set. A request to that hostname is served as the domain named in its `x-slingshot-host` header, and records no event. Every lookup of such a request is keyed by that domain, and every answer is `Cache-Control: no-store` with `Vary: x-slingshot-host`. Keep the secret unset outside cutovers, and never set it to a live shortlink hostname. See ADR [0017](../../docs/adrs/0017-cutover-verification-through-a-redirect-verify-hostname.md) and `packages/cli/README.md`.

## Generated binding types

Each Worker package commits `worker-configuration.d.ts`. After any change to a binding or var in its `wrangler.toml`, regenerate it with `npm run types -w packages/<p>`. The package's `typecheck` script runs `types:check` first, so `npm run typecheck` and CI fail when the file is stale.

## No routes in `wrangler.toml`

The Workers declare no `route`, `routes` or `zone_name`, and keep `workers_dev = false`. Shortlink hostnames are attached as Workers Custom Domains by the CLI, and the deploy attaches none. See ADR [0011](../../docs/adrs/0011-shortlink-hostnames-are-custom-domains-outside-wrangler-config.md).

## MCP App views

The admin Worker's MCP App views (`packages/admin/apps/`) run in the MCP host's sandboxed iframe and show text from scanners and third-party pages. See ADR [0021](../../docs/adrs/0021-mcp-apps-are-self-contained-views-served-by-the-admin-worker.md).

- A view gets data only through MCP tools: the result of the tool that opened it, and `tools/call` through the host's bridge. It makes no network request (`fetch`, XHR, WebSocket, a remote `<img>`, `<script>` or stylesheet); `apps/test/no-network.ts` makes `fetch` and XHR throw in tests.
- Declare no `_meta.ui.csp` domains (`connectDomains`, `resourceDomains`, `frameDomains`) without an ADR. The views rely on the spec's default policy, which blocks every remote origin.
- Render every value through the escaping `html` tag (`apps/shared/html.ts`), and assign to `innerHTML` only that tag's output. Build no `href` or `src` from tool data; the one exception is an `<img>` whose source passes `isImageDataUrl` (a `data:image/(png|jpeg|gif|webp);base64,` URL).
- Never commit `src/mcp/apps/views.gen.ts`. It is rebuilt by `npm run apps:build -w packages/admin`, by the admin `typecheck` and `test` scripts, and by Wrangler's `[build]` on `types`, `dev` and `deploy`.

## Coverage

Coverage in the Workers pool uses the `istanbul` provider. The default `v8` provider does not work inside the Workers runtime.
