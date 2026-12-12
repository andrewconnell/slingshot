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

- OpenTelemetry export arrives with issue #9 and follows the same rule.

## References

- Issue: #2
- Related ADRs: [0001](0001-cloudflare-only-architecture.md)
