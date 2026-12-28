---
number: "0026"
title: The nightly roll-up replaces each UTC day from Analytics Engine
status: Accepted
approval_date: 2026-12-16
---

# The nightly roll-up replaces each UTC day from Analytics Engine

## Context

### Problem

The redirect Worker records each click and each not-found request as an Analytics Engine data point. Stats and reports read only D1 (`click_daily`, `click_breakdown`, `not_found_daily`). A nightly job must turn the events into D1 rows, and the spec requires it to be "safe to re-run for a day". Events can arrive late, a run can fail partway, and Analytics Engine samples data at high volume.

### Current State

- The event layout is core's `EVENT_BLOBS` (`packages/core/src/events.ts`): `hostname`, `path`, `linkId`, `outcome` (`redirect`, `expired`, `passthrough`, `not-found`), `country`, `referrerHost`, `browser`, `os`, `device`, `bot` (`human`, `preview`, `search`, `other`), in `blob1` to `blob10` of dataset `slingshot_events`.
- `click_daily` and `click_breakdown` have a `source` column. `src/history/service.ts` writes the `shortio` rows of the short.io import, and the `edge` rows had no writer (ADR [0016](0016-short-io-migration-runs-through-an-archived-idempotent-cli.md)).
- The not-found view treats `not_found_daily.path` as the URL path without its leading `/`, case kept, at most 256 characters (ADR [0021](0021-mcp-apps-are-self-contained-views-served-by-the-admin-worker.md)).
- The admin Worker reads Analytics Engine through the SQL API with a read-only token (ADR [0025](0025-the-admin-worker-holds-an-analytics-read-token.md)). Analytics Engine keeps data for about 3 months.

### Goals

1. Running the roll-up for a day any number of times leaves the latest counts, never a sum.
1. Late events are counted without a manual step.
1. A failure writes nothing for that day, and never leaves a day half-replaced.
1. `shortio` rows are never touched.

### Constraints & Considerations

- D1 has no transaction across requests, but one `batch()` is atomic.
- A day whose events have aged out of Analytics Engine answers empty, so replacing it would wipe real rows.
- Analytics Engine samples: each row's `_sample_interval` says how many events it stands for.
- Logs carry fixed messages, days, counts and codes only (ADR [0012](0012-no-invocation-logs-on-either-worker.md)).

### Options Considered

**Option 1: replace each UTC day whole in one D1 batch (chosen).**

- Summary: query every count for the day first, then one batch deletes the day's `edge` and not-found rows and inserts the new ones.
- Pros: a re-run is exact; late events are picked up by re-running; a failure before the batch writes nothing.
- Cons: every re-run rewrites the whole day.

**Option 2: upsert with `ON CONFLICT … DO UPDATE SET clicks = excluded.clicks`.**

- Summary: write each row's new count over the old one.
- Pros: no delete.
- Cons: a row Analytics Engine no longer returns (a link with no clicks after all, a value that fell out) keeps its old count.

**Option 3: add counts incrementally from a stored watermark.**

- Summary: remember the last event time read and add only newer events.
- Pros: reads less.
- Cons: a re-run double-counts unless the watermark and the counts commit together; late events before the watermark are lost.

## Decision

| Item | Description |
| --- | --- |
| Chosen Solution | Option 1 |
| Rationale | Replacement makes a re-run exact by construction, and one D1 batch makes it atomic |
| Rejected Alternatives | Option 2 (keeps stale rows); Option 3 (double counts and loses late events) |
| Key Assumptions | One operator's day is far below 10,000 rows per query; Analytics Engine keeps at least 80 days |
| Implementation Outline | `packages/admin/src/rollup/queries.ts` (SQL builders and row readers), `src/rollup/service.ts` (`rollupDay`, `rollupRecent`), run by the `30 2 * * *` cron in `src/jobs/scheduled.ts`; indexes in `packages/core/migrations/0004_nightly_jobs.sql` |
| Approval | Pending |

The rules:

- **What a click is.** An event with a link id, outcome `redirect` or `expired`, and bot class `human`. `passthrough` (always served to a preview bot) and the `preview`, `search` and `other` bot classes are not clicks. Breakdowns (`country`, `referrer_host`, `browser`, `os`, `device_class`) use the same filter and skip an empty value, as the short.io import does, so a dimension's sum can be below the day's clicks.
- **What a not-found row is.** An event with outcome `not-found` and no link id (an unknown path), of every bot class: a crawler hitting a dead path is worth seeing. A request for a scheduled link, or an expired link without an expired destination, carries a link id and is not listed, because creating a link for that path would fail with `slug_taken`. `path` is written exactly as the event records it: the URL path without its leading `/`, case kept, at most 256 characters. `last_referrer_host` is the referrer of the day's latest event (`argMax(<referrerHost>, timestamp)`), and `''` becomes `NULL`. Rows join `domain` by hostname, so a hostname with no domain row is dropped.
- **Counts.** Every count is `SUM(_sample_interval)`, so sampled events count as what they stand for. A count must be a non-negative safe integer or a string of 1 to 15 digits (64-bit sums may come quoted); any unreadable row or field fails the day as `malformed`. Rows with a count of 0 are dropped.
- **Day bounds.** A day is `timestamp >= toDateTime(<start>) AND timestamp < toDateTime(<end>)`, with `<start>` and `<end>` the unix seconds of the day's and the next day's 00:00 UTC. `toDateTime` of a number is UTC; the date-string form has no documented default zone, which would shift every day by the account's zone.
- **The queries.** Seven per day, all before any write: clicks per link, one per breakdown dimension, and not-found per hostname and path. Each is `LIMIT 10001`. More than 10,000 rows (`ROLLUP_MAX_ROWS`) fails the day as `too_many_rows` and writes nothing. Shape of the clicks query:

  ```sql
  SELECT blob3 AS link_id, SUM(_sample_interval) AS clicks
  FROM slingshot_events
  WHERE timestamp >= toDateTime(<start>) AND timestamp < toDateTime(<end>)
  AND blob3 != '' AND blob4 IN ('redirect', 'expired') AND blob10 = 'human'
  GROUP BY blob3 ORDER BY link_id LIMIT 10001
  ```

  `GROUP BY` names the blob columns and `ORDER BY` names the select aliases: Analytics Engine SQL refuses `ORDER BY` on a blob column with HTTP 422 (`unable to find type of column`), with or without rows. The aliases also name the fields of the answer's rows.

- **Replace per day.** One D1 `batch()` per UTC day: `DELETE` the day's `edge` rows in `click_daily` (`date`) and `click_breakdown` (`period` = the day), and the day's `not_found_daily` rows; then `INSERT … SELECT … FROM json_each(?)` joined to `link` or `domain`, in chunks of 500 rows (`ROLLUP_INSERT_CHUNK`). A row for a deleted link or an unknown hostname is dropped by the join, not a foreign key error. `src/rollup/service.ts` is the only writer of `source = 'edge'` rows and of `not_found_daily`, and never touches a `source = 'shortio'` row.
- **3-day lookback.** Each nightly run (02:30 UTC) rolls up the 3 complete UTC days before it (`ROLLUP_LOOKBACK_DAYS`), oldest first, so late events and a failed night are picked up by the next two runs. A failed day logs `slingshot: rollup failed` with the day and a code (`not_configured`, `network`, `timeout`, `status`, `malformed`, `too_many_rows`, `out_of_range` or `error`), the other days still run, and the job then rejects. A `status` failure also logs the HTTP status.
- **Before the first event.** Analytics Engine creates a dataset, and the types of its columns, on its first write, so until the redirect Worker records an event every roll-up query fails with 422. On a 422 the roll-up asks `SHOW TABLES`; when `slingshot_events` is not listed, the day has no events: it writes nothing and logs `slingshot: rollup done` with zero counts and `noEvents: true` (issue [#48](https://github.com/andrewconnell/slingshot/issues/48)). A 422 while the dataset exists still fails the day.
- **80 days.** `rollupDay` refuses (`out_of_range`) today, a later day, and a day more than 80 days back (`ROLLUP_MAX_AGE_DAYS`), before any query, because an empty answer for a day Analytics Engine no longer holds would wipe real rows.
- **No manual trigger.** There is no REST or MCP operation to roll up a day on demand. A day is re-rolled by the next three nightly runs; an older day is not re-rolled automatically.

## Consequences

Positive Impacts:

- A re-run, or a later run that sees more late events, leaves exactly the latest counts.
- A failure before the batch writes nothing for that day, and the batch itself is atomic.
- `shortio` history and edge counts live side by side, so the stats chart shows where one stops and the other starts.

Trade-Offs:

- Edge clicks for a day appear only after the next 02:30 UTC run, so today's `edge` count is always 0.
- Every night rewrites three days of rows.
- An empty answer for a real day in the window deletes that day's rows; that is the intent (Analytics Engine is the record), but it means a day can only be as complete as Analytics Engine still is.

Risks & Mitigations:

- A day exceeds 10,000 rows in one query (many links or many distinct not-found paths) → the day fails with `too_many_rows` and writes nothing, so no partial day is stored; the limit is a constant to raise, or the queries can be paged, if an instance ever reaches it.
- Analytics Engine answers oddly (HTML, a missing `data`, a quoted or negative count) → the client and readers fail closed with a code and the day writes nothing.
- A day older than 3 days missed every run (for example the token was invalid for a week) → it is not re-rolled automatically; a manual trigger is a possible follow-up, and a day older than 80 days cannot be re-rolled.
- Sampling at high volume makes counts estimates → `SUM(_sample_interval)` is Analytics Engine's documented way to count sampled rows.

Follow-Up Actions:

- A REST or MCP operation to roll up a chosen day on demand, if missed days turn out to matter.

## References

- Issue: [#9](https://github.com/andrewconnell/slingshot/issues/9)
- PR: [#29](https://github.com/andrewconnell/slingshot/pull/29)
- Design: `docs/superpowers/specs/issue-1066-20261212-slingshot-shortlinks-design.md` (sections "Crons", "Storage", "Data model")
- Code: `packages/admin/src/rollup/queries.ts`, `packages/admin/src/rollup/service.ts`, `packages/admin/src/rollup/analytics.ts`, `packages/core/migrations/0004_nightly_jobs.sql`
- Related ADRs: [0012](0012-no-invocation-logs-on-either-worker.md), [0016](0016-short-io-migration-runs-through-an-archived-idempotent-cli.md), [0021](0021-mcp-apps-are-self-contained-views-served-by-the-admin-worker.md), [0025](0025-the-admin-worker-holds-an-analytics-read-token.md)
