---
number: "0012"
title: No persisted invocation logs on either Worker
status: Proposed
approval_date:
---

# No persisted invocation logs on either Worker

## Context

### Problem

Workers Logs can persist an invocation log for every request, with the request URL and headers. Each Worker's requests carry data that must not be stored.

### Current State

- The admin Worker's requests carry OAuth authorization codes and tokens in query strings.
- The redirect Worker's requests carry the client IP address and the full user agent in headers. Slingshot stores neither for clicks (ADR [0001](0001-cloudflare-only-architecture.md)).
- Observability is otherwise wanted: application logs and, later, OpenTelemetry export.

### Goals

1. No IP address, full user agent, query string or token is persisted by the platform.
1. Application logs stay available for diagnosis.

### Constraints & Considerations

- Persisted invocation logs cannot be redacted per field.
- Application logs are written by the code, so their content is controlled in review.

### Options Considered

**Option 1: invocation logs off on both Workers, application logs on (chosen).**

- Summary: `[observability.logs] invocation_logs = false` and `[observability.traces] enabled = false` in both `wrangler.toml` files; `observability.enabled` stays `true`.
- Pros: nothing sensitive is persisted by the platform; diagnosis still works.
- Cons: no per-request trail for debugging.

**Option 2: invocation logs on for the redirect Worker only.**

- Summary: keep request logs where no tokens travel.
- Pros: a request trail for the hot path.
- Cons: stores client IP and user agent, which the product promises not to keep.

**Option 3: observability off entirely.**

- Summary: no Workers Logs at all.
- Pros: nothing stored.
- Cons: loses application logs and error visibility.

## Decision

| Item | Description |
| --- | --- |
| Chosen Solution | Option 1 |
| Rationale | The privacy promise covers platform logs as much as the event dataset |
| Rejected Alternatives | Option 2 (stores IP and user agent); Option 3 (no error visibility) |
| Key Assumptions | `invocation_logs = false` stops persistence of request URLs and headers; Cloudflare documents that `observability.enabled = true` starts enabling automatic tracing with a future `compatibility_date`, and trace spans capture URLs and query strings, so tracing is pinned off |
| Implementation Outline | Both `wrangler.toml` files set `invocation_logs = false` and `[observability.traces] enabled = false`; code logs only fixed messages and link or domain ids; the rule is in `.claude/rules/WORKERS.md` |
| Approval | Pending |

## Consequences

Positive Impacts:

- Nothing in a request's URL or headers reaches Workers Logs.

Trade-Offs:

- Debugging a single request relies on application logs and the event dataset.

Risks & Mitigations:

- Code logs a request detail by mistake → `console.*` calls carry only fixed messages and ids, enforced in review.

Follow-Up Actions:

- Done in issue [#9](https://github.com/andrewconnell/slingshot/issues/9): OpenTelemetry export follows the same rule. It exports logs only, and traces stay off (see [Amendments](#amendments)).
- Once a destination is set, confirm in production whether uncaught exceptions reach it with `invocation_logs = false`. Until then, only application logs are known to be exported.

## Amendments

- 2026-12-14, issue [#9](https://github.com/andrewconnell/slingshot/issues/9): OpenTelemetry export. The decision is unchanged; the Follow-Up Actions were updated in place. What was added:
  - **Logs only.** Both Workers export their logs over OpenTelemetry to a destination created in the Cloudflare dashboard (**Observability** > **Destinations**, type Logs, with the OTLP endpoint and its auth header). Both `wrangler.toml` files set `enabled = true` under `[observability.logs]`, keep `invocation_logs = false`, and leave `persist` at its default, so Workers Logs stays on as the spec asks.
  - **The destination is filled at deploy.** Its name is an instance value, so it is not committed. Both deploy workflows run `scripts/fill-otel-destination.mts` before `wrangler deploy`: with the optional GitHub secret `CLOUDFLARE_OBSERVABILITY_LOGS_DESTINATION` set, it inserts `destinations = ["<name>"]` under `[observability.logs]`; unset, export stays off. A name must match `^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`, or the deploy fails before `wrangler deploy`. `scripts/fill-otel-destination.test.mts` also asserts that each committed file, and each filled one, keeps `invocation_logs = false` and `[observability.traces] enabled = false`.
  - **Traces stay off.** Workers trace spans record `url.full`, `url.query` and `user_agent.original`: OAuth codes and tokens on the admin Worker, the full user agent on the redirect Worker. This narrows the spec's "errors, traces, logs".
  - **What is exported.** Application logs (`console.*`), which carry only fixed messages, ids, job names, UTC days, counts and failure codes. A failed scheduled job is visible because `runScheduled` logs `slingshot: job failed` with the job name before it throws. Whether uncaught exceptions are exported is not documented and is confirmed in production (Follow-Up Actions).
- 2026-12-27, issue [#57](https://github.com/andrewconnell/slingshot/issues/57): the decision is unchanged. The Workers are now configured in `cloudflare.config.ts` instead of `wrangler.toml` (ADR [0032](0032-workers-are-built-and-deployed-with-the-cloudflare-cli.md)). The settings are `logs: { invocationLogs: false }` and `traces: { enabled: false }`, the destination is read at build time instead of filled into the file, and `scripts/worker-config.test.mts` replaces `scripts/fill-otel-destination.test.mts`.

## References

- Issue: #2
- Related ADRs: [0001](0001-cloudflare-only-architecture.md)
