---
number: "0014"
title: "Admin writes go through services: one D1 batch with change_log and a write guard, awaited KV write-through, delayed reconcile"
status: Proposed
approval_date:
---

# Admin writes go through services: one D1 batch with `change_log` and a write guard, awaited KV write-through, delayed reconcile

## Context

### Problem

The admin Worker changes links, domains, templates and tags through the REST API now, and through MCP (issue [#6](https://github.com/andrewconnell/slingshot/issues/6)) and CSV apply (issue [#7](https://github.com/andrewconnell/slingshot/issues/7)) later. Every link change must reach KV, must leave a `change_log` row, and must not overwrite a change made in between. The redirect Worker also writes KV: on a KV miss it reads D1 and puts the record back in `waitUntil`. If that D1 read happens before an admin edit or delete commits, and its put lands after the admin's KV write, the stale or deleted record is served for up to 14 days (the KV TTL).

### Current State

- D1 is the source of truth and KV is a disposable read-through cache with a versioned record shape (ADRs [0001](0001-cloudflare-only-architecture.md), [0010](0010-kv-link-records-are-a-versioned-disposable-cache.md)).
- Core's `linkRecordFromRow` and `domainRecordFromRow` fail a record closed when a URL is not printable ASCII or a date is not ISO 8601 with an offset and a 4-digit year.
- KV allows one write per second per key, is eventually consistent, and has no compare-and-set.
- The redirect Worker reads KV, then its 120 s Cache API not-found entry, then D1.

### Goals

1. One code path per write, so the REST API, MCP and CSV apply get the same KV sync, `change_log` and cross-row rules.
1. A link or domain change is visible in KV when the API answers.
1. An edit or delete never ends with the old or deleted record in KV because of a late write-back.
1. A write that read a link which changed in between writes nothing.
1. No committed row is unservable.

### Constraints & Considerations

- D1 has transactions only per `batch()`, with no interactive transaction.
- A Worker may keep running for 30 s after its response through `waitUntil`.
- The KV free tier allows 1,000 writes a day, so extra writes must stay small and per change.
- The schema keeps `0001_initial.sql`. A composite foreign key for "a domain's default template is on that domain" would mean rebuilding `domain` under its `link` children.

### Options Considered

**Option 1: service modules as the only writers, one D1 batch per change, awaited KV write, delayed reconcile (chosen).**

- Summary: plain functions over a `ServiceContext` own every write. Each link change is one D1 batch with its `change_log` row and a per-write guard, then an awaited KV write, then a KV reconcile from D1 about 10 s later.
- Pros: cross-row rules live in one place in code. KV is current when the API answers. A late write-back is undone.
- Cons: callers must not bypass the services. One more D1 read and KV write per edit or delete.

**Option 2: database triggers and constraints for cross-row rules, KV written by whichever caller changes D1.**

- Summary: triggers enforce the rules, and each entry point writes KV itself.
- Pros: rules hold even for raw SQL.
- Cons: the composite foreign key needs a table rebuild. KV sync and `change_log` would be repeated per entry point and drift.

**Option 3: stop the write-back with KV-side markers.**

- Summary: tombstones, a version field in the record, or delete-then-write ordering, so the redirect Worker's put loses.
- Pros: no delayed work.
- Cons: does not work. KV has no compare-and-set, and the stale writer is the redirect Worker, which puts whatever it read from D1 after anything the admin wrote first.

## Decision

| Item | Description |
| --- | --- |
| Chosen Solution | Option 1 |
| Rationale | Only one code path can keep D1, `change_log` and KV in step. Only a write after the stale put can undo it, and a delayed re-read of D1 is the cheapest such write |
| Rejected Alternatives | Option 2 (table rebuild, KV logic repeated per entry point); Option 3 (KV cannot refuse a later put) |
| Key Assumptions | D1 reads go to the primary (no Sessions API or read replicas in either Worker). A redirect write-back lands within 10 s of its D1 read |
| Implementation Outline | Services in `packages/admin/src/{links,domains,templates,tags}/`; KV in `src/service/kv-sync.ts`; normalization in `src/service/schemas.ts` and `src/service/d1-errors.ts` |
| Approval | Pending |

The rules:

- **Services are the only writers.** `packages/admin/src/{links,domains,templates,tags}/` write `link`, `link_tag`, `tag`, `domain` and `template`. They enforce the cross-row rules in code, for example that a domain's default template is on that domain, and the schema's `RESTRICT` and `CASCADE` foreign keys stay as backstops. MCP and CSV apply call the services, never raw SQL. Recorded as a rule in `.claude/rules/WORKERS.md`.
- **An import keeps its short.io behavior.** A link create with `source: 'shortio-import'` takes no defaults from the domain's default template, so an imported link gets no expiry, UTM parameters, tags or passthrough it did not have on short.io. A template the import names still applies. Without this rule, an import on a domain with a default template that sets `defaultExpiry` would expire links that never expired on short.io.
- **One D1 batch per link change, with a per-write guard.** Each write gets a fresh id. An update or delete puts the `change_log` row first, inserted only if the link's `updated_at` is still the value the service read (`INSERT … SELECT … WHERE EXISTS (… updated_at = <old>)`). Every later statement of the batch (the link `UPDATE` or `DELETE`, the `link_tag` delete, and the `tag` and `link_tag` inserts) runs only if `EXISTS (SELECT 1 FROM change_log WHERE id = <this write's id>)`. When the guard fails, nothing is written and the API answers `409 conflict`. The id is unique per request, so two writers that compute the same new `updated_at` cannot both write. A create inserts the link first, then its `change_log` row (guarded on the new link's `updated_at`), then its tag statements (guarded on the write id).
- **`change_log` for every link change.** One row per create, update or delete, in the change's own batch, with `before` and `after` as the API's `Link` objects. The row's `created_at`, and the `created_at` of a tag the change creates, is the link's new `updated_at` stamp, not the request clock. The new `updated_at` is `max(now, old + 1 ms)`, so the log never sorts before the `updatedAt` it records. A `PATCH` that changes nothing writes no row and no KV.
- **Domain and template updates are single-row, last-writer-wins.** They have no bulk path and no `change_log`, and an update sets only the patched columns.
- **D1 first, then an awaited KV write.** The KV `put` or `delete` runs before the response, not in `waitUntil`, so a client that creates a link and requests it at once gets the KV record. A failed KV call is retried once after 1.1 s. If it still fails, the API logs `slingshot: kv sync failed` with the id and answers success, because the change is committed. A slug or domain change also deletes the old key.
- **Delayed reconcile after every link or domain update or delete.** The service schedules a reconcile through `ctx.waitUntil`. After 10 s it reads D1 with core's `findLinkRow` or `findDomainRow` (the redirect Worker's own queries) for every affected key, the old and the new one after a move, and writes KV from that: `put` when the row maps to a record, `delete` when there is no row or it is unservable. It never reads KV first, because an edge-cached read could hide the stale value. Creates get no reconcile: a create has nothing stale to resurrect.
- **Normalize on write.** URLs are stored as `new URL(x).href` (printable ASCII, at most 2048 characters). Dates are stored as `toISOString()` within the years 0000 to 9999. Only the `HttpUrl` and `IsoDateTime` schemas, `toD1Time()` and the OpenGraph fetcher produce these values. Before the batch, `servableLinkRecord` or `servableDomainRecord` builds the KV record from the row to be committed, so a validation bug fails the request instead of storing a row the redirect Worker refuses.
- **Constraint races map to API errors.** A `UNIQUE` or foreign key failure inside a batch maps through one `rethrowAs()` helper: a slug taken in between → `409 slug_taken`; a domain deleted between the lookup and a link create or move, or a template create → `400 unknown_domain`.

## Consequences

Positive Impacts:

- The REST API, MCP and CSV apply share one write path, so KV, `change_log` and the cross-row rules cannot drift between them.
- A created or edited link is in KV when the API answers.
- A late write-back of an old or deleted record is undone within about 10 s.
- A conflicting write leaves no partial change, no `change_log` row and no orphan tag.

Trade-Offs:

- Each edit or delete costs one more D1 read and one more KV write per affected key, against the KV free tier's 1,000 writes a day.
- Cross-row rules hold only for code that goes through the services. Raw SQL against D1 bypasses them.

Risks & Mitigations:

- A redirect write-back that lands more than 10 s after its D1 read (a stalled isolate) is not undone → it ages out at the 14-day TTL, and a re-save fixes it. A nightly KV reconcile could be added; issue [#9](https://github.com/andrewconnell/slingshot/issues/9) added the crons but not this job.
- Both the KV write and the reconcile fail → the old record stays until its TTL. Both failures are logged with the id.
- D1 read replicas or the Sessions API are adopted later → the reconcile could read a stale replica. Revisit this ADR before enabling either.

Follow-Up Actions:

- MCP (issue [#6](https://github.com/andrewconnell/slingshot/issues/6)) and CSV apply (issue [#7](https://github.com/andrewconnell/slingshot/issues/7)) call the services and map `ApiFailure` the same way.
- A nightly KV reconcile stays a candidate. Issue [#9](https://github.com/andrewconnell/slingshot/issues/9) added the cron triggers but not this job, because it was not in that issue's acceptance criteria.

## Amendments

- 2026-12-14, issue [#9](https://github.com/andrewconnell/slingshot/issues/9) (link health, ADR [0027](0027-link-health-is-checked-hourly-in-batches.md)). The decision is unchanged; one Risk and the Follow-Up Actions were updated in place. What changed:
  - **Health columns are written outside `updateLink`.** `src/links/health.ts` writes only `health_status`, `health_http_status` and `health_checked_at`, guarded by `WHERE id = ? AND destination = ?`, with no `change_log` row, no `updated_at` bump, no KV write and no reconcile. A health check is not a user change, the KV record carries no health, and bumping `updated_at` would make a CSV row `stale` or a bulk plan row `changed`. It stays in `src/links/`, so the services are still the only writers of `link`.
  - **`updateLink` resets health on a destination change.** When the destination changes, the update sets the three health columns to `NULL` in the same guarded statement, so the next hourly run checks the new destination and no stale problem is shown.

## References

- Issue: [#4](https://github.com/andrewconnell/slingshot/issues/4)
- PR: [#18](https://github.com/andrewconnell/slingshot/pull/18)
- Code: `packages/admin/src/links/write.ts`, `packages/admin/src/links/change-log.ts`, `packages/admin/src/service/kv-sync.ts`, `packages/admin/src/links/health.ts`
- Related ADRs: [0001](0001-cloudflare-only-architecture.md), [0010](0010-kv-link-records-are-a-versioned-disposable-cache.md), [0015](0015-outbound-opengraph-fetching-policy.md), [0027](0027-link-health-is-checked-hourly-in-batches.md)
