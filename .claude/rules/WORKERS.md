# Cloudflare Workers

Rules for the Worker packages (`packages/redirect`, `packages/admin`) and their `wrangler.*` files. See ADR [0001](../../docs/adrs/0001-cloudflare-only-architecture.md) for why everything runs on Cloudflare.

## No instance values in `wrangler.*`

This repo is public. A `wrangler.*` file holds no account id, zone, route, hostname, or real D1 or KV id. Every such value is a placeholder (`PLACEHOLDER_SET_BY_BOOTSTRAP`) that CI substitutes at deploy time from repository variables and secrets. The `scripts/no-committed-ids.mts` guard fails the build when a tracked `packages/*/wrangler.*` file holds an `account_id`, a route, a `zone_name` or `zone_id`, or a D1 or KV id (preview ids included) that is not the placeholder. It does not scan other files and does not detect hostnames, so keep those out by review.

## Never deploy or mutate remotely from a local machine

- Never run `wrangler deploy` locally. Deploys run in CI after the release gate, and the `deny` list in `.claude/settings.json` blocks any command line containing `wrangler deploy`, `wrangler pages deploy`, `wrangler triggers deploy`, `wrangler versions deploy` or `upload`, `wrangler rollback`, `wrangler delete`, or `wrangler secret` / `wrangler versions secret` with `put`, `bulk` or `delete`, however it is launched (`npx`, `npm exec`). The patterns also deny harmless command lines that merely contain the text, such as a grep of the docs, and that is acceptable.
- No `package.json` defines a deploy or secret script (for example `npm run deploy`), because the deny list matches the command line and cannot see through a script.
- Never run a Wrangler command with `--remote` (D1 queries, migrations, KV writes). Mutations against real resources run in CI.
- Local work uses `--local` state and the Workers test pool.

## Cron triggers use weekday names

In a cron expression, write weekdays by name (`SUN`, `MON`), never by number. Cloudflare numbers weekdays differently from standard cron, so `0` is ambiguous; names read the same everywhere.

## No persisted invocation logs on the admin Worker

The admin Worker's requests carry OAuth authorization codes and tokens in query strings, so it must not persist invocation logs (Workers Logs `invocation_logs` stays `false`; application logs and OpenTelemetry export are fine). Persisted invocation logs would store those URLs. Keep logging in code explicit and free of request URLs, query strings, and headers.

## Coverage

Coverage in the Workers pool uses the `istanbul` provider. The default `v8` provider does not work inside the Workers runtime.
