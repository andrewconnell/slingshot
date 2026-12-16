---
number: "0027"
title: Link health is checked hourly in batches of 100, under the outbound fetch policy
status: Accepted
approval_date: 2026-12-16
---

# Link health is checked hourly in batches of 100, under the outbound fetch policy

## Context

### Problem

The spec asks for a "nightly health check": request each link's destination, record its status, and flag 404s, 5xx answers, DNS failures and redirect loops, "spread across runs or a queue to stay within subrequest limits". How to spread it is left to the builder. Every probe is an outbound request to a URL a signed-in caller chose, so it carries the same SSRF risk as the OpenGraph fetch.

### Current State

- `link` has `health_status`, `health_http_status` and `health_checked_at`. The health report and the search `health` filter read them, and `HEALTHY_STATUS = 'ok'` in `src/reports/service.ts` is the only healthy status.
- ADR [0015](0015-outbound-opengraph-fetching-policy.md) sets the outbound policy: manual redirects, at most 5, every hop checked with `isFetchableUrl`, a fixed User-Agent, no cookies, and `global_fetch_strictly_public`.
- `updateLink` is the only writer of `link` rows, with `change_log`, an `updated_at` guard, a KV write and a reconcile (ADR [0014](0014-admin-writes-go-through-services-with-kv-write-through-and-reconcile.md)). The KV record carries no health.
- Workers Paid allows 10,000 subrequests per invocation and 6 simultaneous open connections; a cron of an hour or more gets 15 minutes of CPU. Workers Free allows 50 subrequests.

### Goals

1. Every link is checked about once a day, at any number of links, within one invocation's limits.
1. Each failure mode gets its own status, and one bad destination never stops the run.
1. A check never counts as a user change: no `change_log` row, no `updated_at` bump, no KV write.
1. A result for an old destination is never recorded.

### Constraints & Considerations

- Security: a probe follows the outbound policy unchanged, and logs no URL, path or error message.
- A nightly run of every link would exceed the subrequest limit with a few thousand links (each link can take 6 requests).
- A recorded check must not make a CSV row `stale` or a bulk plan row `changed`, both of which compare `updated_at`.

### Options Considered

**Option 1: an hourly cron that checks the 100 most overdue links (chosen).**

- Summary: `15 * * * *` probes up to 100 links that are due, oldest check first, 6 at a time.
- Pros: bounded work per run; no queue to operate; every link is checked about daily up to 2,400 links, and round-robin beyond.
- Cons: a check runs every hour, not "nightly" as the spec words it.

**Option 2: one nightly run of every link.**

- Summary: the spec's literal reading.
- Pros: one run a day.
- Cons: unbounded subrequests and wall time; fails once the link count grows.

**Option 3: a Queue fed by a nightly cron.**

- Summary: the cron enqueues every link, and a consumer probes them.
- Pros: scales without a batch size.
- Cons: a Queue binding, a consumer and their configuration to deploy and operate, for a load an hourly batch covers.

## Decision

| Item | Description |
| --- | --- |
| Chosen Solution | Option 1 |
| Rationale | It is the simplest spread that stays inside one invocation's limits and checks each link about daily. This is the builder's call on "how the health check is spread", and a deliberate change from the spec's "nightly health check" |
| Rejected Alternatives | Option 2 (unbounded); Option 3 (a queue to operate for no gain at this scale) |
| Key Assumptions | Workers Paid. An instance has a few thousand links at most, so 2,400 checks a day cover it |
| Implementation Outline | `packages/admin/src/health/probe.ts` (`probeDestination`, `classifyStatus`), `src/health/pool.ts` (`mapLimit`), `src/links/health.ts` (`checkLinkHealth`), `followHops` in `src/og/fetch.ts`, the `15 * * * *` cron in `src/jobs/scheduled.ts` and the admin `wrangler.toml`; `updateLink` in `src/links/write.ts` resets health on a destination change |
| Approval | Pending |

The rules:

- **Schedule.** `[triggers] crons = ["15 * * * *", "30 2 * * *"]` in the admin `wrangler.toml`. Each hourly run at :15 checks up to 100 links (`HEALTH_BATCH_SIZE`). A batch makes at most 600 fetches (100 links × 6 hops) and 2 D1 calls, far under 10,000 subrequests. 24 runs × 100 is 2,400 checks a day.
- **Which links.** Links that are not expired (`expires_at IS NULL OR expires_at > now`), scheduled ones included, that were never checked or were last checked at or before now − 20 hours (`HEALTH_RECHECK_MS`), ordered by `health_checked_at` (never checked first), then `id`. The check scans every account.
- **The probe.** `GET` with `redirect: 'manual'`, the OpenGraph User-Agent, `accept: */*`, no cookies, every body cancelled unread, at most 6 probes in flight (`HEALTH_CONCURRENCY`, the open-connection limit). One 10 s timer covers the whole chain (`HEALTH_TIMEOUT_MS`). Every hop is checked with `isFetchableUrl`, so ADR 0015 applies unchanged. The hop loop is `followHops` in `src/og/fetch.ts`, shared with the OpenGraph fetch: it returns the first non-redirect response of any status, or a failure; the OpenGraph fetch maps that as before, and only the probe turns on loop detection. The probe never throws and never logs.
- **Statuses.** `health_http_status` is the last response's status, or `null` when there was none or the chain was refused.

  | Status | When | `httpStatus` |
  | --- | --- | --- |
  | `ok` | The final response is 200 to 399 and not a followed redirect | the status |
  | `not_found` | 404 or 410 | the status |
  | `denied` | 401, 403 or 429, often bot protection | the status |
  | `client_error` | Any other 4xx | the status |
  | `server_error` | 5xx except 530 | the status |
  | `dns_error` | 530, or a thrown fetch whose message matches `/dns\|name not resolved\|could not resolve\|getaddrinfo\|enotfound/i` | 530, or `null` |
  | `redirect_loop` | A URL repeats in the chain | the last redirect's |
  | `too_many_redirects` | More than 5 redirects | the last redirect's |
  | `bad_redirect` | A redirect without a `Location`, or with one that does not parse | the redirect's |
  | `blocked_url` | A hop fails `isFetchableUrl` | `null` |
  | `timeout` | The chain took more than 10 s | `null` |
  | `unreachable` | Any other thrown fetch, or a status outside 200 to 599 | `null`, or the status |

  Every status but `ok` is a problem.
- **The write.** `src/links/health.ts` writes `health_status`, `health_http_status` and `health_checked_at` only, with `WHERE id = ? AND destination = ?`, in one D1 batch per run. A link edited or deleted during the run is not written. There is no `updated_at` bump, no `change_log` row and no KV write (the KV record has no health). Outside `updateLink`, it is the only writer of the health columns.
- **Reset on a destination change.** `updateLink` sets the three columns to `NULL` when the destination changes, so the new destination is checked at the next run and no stale problem is shown.
- **Logging.** Each run logs `slingshot: health check done` with `checked` and `problems` counts only.

## Consequences

Positive Impacts:

- Bounded, predictable work per run, at any number of links.
- A destination change is checked within the hour.
- A check never makes a CSV export `stale` or a bulk plan row `changed`, and never touches KV.

Trade-Offs:

- About 20 hours between checks of the same link up to 2,000 links (100 an hour × the 20-hour recheck). Beyond that, checks go round-robin and the gap grows to about one hour per 100 links: 24 hours at 2,400 links, and longer beyond.
- The job needs Workers Paid: a 100-link batch can need up to 600 subrequests, over the Free plan's 50.
- `denied` often means the destination blocks bots, not that it is broken, so the health report can show working links as problems.

Risks & Mitigations:

- A probe reaches a private host → every hop is checked with `isFetchableUrl`, and `global_fetch_strictly_public` stays on (ADR 0015).
- A slow destination holds the run → one 10 s timer per link, 6 in flight, so a batch of 100 takes at most about 3 minutes of wall time.
- A health result for an old destination overwrites the reset → the write matches `destination` as well as `id`.
- A thrown error's message carries the URL → the error is dropped inside `followHops`; only whether it looked like a DNS failure is kept.
- The `dns_error` classification matches `/dns/i` on the error message, so a host whose name contains "dns" that fails for another reason can be labeled `dns_error` → only the label is wrong; the link is still a problem.

Follow-Up Actions:

- Once deployed, confirm how a real nonexistent domain reaches `probeDestination` in production (a thrown fetch or a `530` answer), and adjust the `dns_error` rule to match.

## References

- Issue: [#9](https://github.com/andrewconnell/slingshot/issues/9)
- PR: [#29](https://github.com/andrewconnell/slingshot/pull/29)
- Design: `docs/superpowers/specs/issue-1066-20261212-slingshot-shortlinks-design.md` (sections "Crons", "Data model", "Left to the builder")
- Code: `packages/admin/src/health/probe.ts`, `packages/admin/src/health/pool.ts`, `packages/admin/src/links/health.ts`, `packages/admin/src/og/fetch.ts`, `packages/admin/src/jobs/scheduled.ts`
- Related ADRs: [0014](0014-admin-writes-go-through-services-with-kv-write-through-and-reconcile.md), [0015](0015-outbound-opengraph-fetching-policy.md), [0022](0022-csv-bulk-edit-format-and-apply.md)
