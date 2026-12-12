---
number: "0010"
title: KV link records are a disposable cache with a versioned shape
status: Proposed
approval_date:
---

# KV link records are a disposable cache with a versioned shape

## Context

### Problem

Both Workers touch the KV link and domain records: the admin Worker writes them on every create, edit and delete, and the redirect Worker reads them and writes them back after a D1 miss. The two Workers deploy separately, so at any moment one can be running a newer record shape than the other. A record that one Worker cannot read must not break redirects or turn into a loop of KV writes and D1 reads.

### Current State

- D1 is the source of truth and KV is a read-through cache (ADR [0001](0001-cloudflare-only-architecture.md)).
- Records carry a version field `v`, currently `1`, parsed by core's `parseLinkRecord` and `parseDomainRecord`.
- KV's free tier allows 1,000 writes a day, so a bad row must never be rewritten on every request.

### Goals

1. A deploy order or a failed deploy never breaks redirects for a record shape the Worker does not know.
1. Additive changes need no coordinated deploy.
1. An unservable row costs at most one KV read and one cache read per request, never a D1 query or a KV write.

### Constraints & Considerations

- KV is eventually consistent and every record can be rebuilt from D1.
- Cloudflare Workers cannot share a deploy, so compatibility has to live in the record rules.

### Options Considered

**Option 1: versioned records that readers treat as disposable (chosen).**

- Summary: optional fields keep the version; any other change bumps it; a reader treats an unknown version or an unparseable record as a miss and rebuilds from D1.
- Pros: tolerant of mixed deploys; no migration of KV; no data is lost because KV holds none that D1 lacks.
- Cons: a miss costs a D1 query until the record is rewritten.

**Option 2: strict records that fail the request on an unknown shape.**

- Summary: a reader that does not understand a record answers an error.
- Pros: surfaces drift immediately.
- Cons: a mixed deploy takes redirects down.

**Option 3: unversioned records, readers ignore what they do not know.**

- Summary: no `v`; every change must be additive.
- Pros: simplest.
- Cons: a rename or a change of meaning is silently misread.

## Decision

| Item | Description |
| --- | --- |
| Chosen Solution | Option 1 |
| Rationale | KV can always be rebuilt from D1, so a record that cannot be read is a cache miss, not an error |
| Rejected Alternatives | Option 2 (a mixed deploy breaks redirects); Option 3 (a change of meaning goes unnoticed) |
| Key Assumptions | D1 holds every field a record is built from; the admin Worker writes records with core's `linkRecordFromRow` and `domainRecordFromRow` |
| Implementation Outline | Rules in core `types.ts` and `d1.ts`; read and write-back in `packages/redirect/src/store.ts` |
| Approval | Pending |

The rules:

- **Adding an optional field keeps `v: 1`.** Readers drop unknown keys, also inside `utm` and `og`, and omit `utm` or `og` when nothing known is left. A known key with a value of the wrong type still rejects the record.
- **Removing or renaming a field, or changing its meaning, bumps `v`.** Readers treat an unknown `v` as a miss.
- **Reader support ships in an earlier release than any writer change that needs it.** Both Workers deploy from one release push with no ordering between them, so deploy order cannot protect a bump of `v`. The release that teaches the redirect Worker a new `v` ships first; the release that makes the admin Worker write that `v` ships later. Until then, a reader that sees an unknown `v` treats it as a miss.
- **D1 columns the redirect Worker reads follow expand/contract.** The redirect Worker reads D1 directly with an explicit column list (`LINK_SQL` and `DOMAIN_SQL` in core `d1.ts`), and the admin deploy owns the migrations, so a column rename or drop would make every KV miss fail until the redirect Worker redeploys. Never rename or drop such a column in the same release that stops reading it: add the new column first, switch the readers in a release, and remove the old column in a later one.
- **An unparseable record is a miss,** rebuilt from D1.
- **A rebuilt record is written to KV only if `parseLinkRecord` accepts it.** A D1 row that cannot produce a valid record is served as not-found, logged once per miss with its link id, cached in the Cache API not-found cache, and never written to KV, so the next request costs one KV read and one cache read.
- **Records are written with a 14-day expiry** (`LINK_KV_TTL_SECONDS`), so a stale record ages out.
- **Stored destinations are `new URL(x).href`.** Core's `isHttpUrl` rejects any destination containing characters outside printable ASCII, so a destination that is not normalized makes the record unservable. Writers must normalize.

## Consequences

Positive Impacts:

- A mixed or half-finished deploy never takes redirects down, provided the reader-first release rule and the expand/contract rule for D1 columns are followed.
- A bad row cannot exhaust KV writes or hammer D1.

Trade-Offs:

- A record the redirect Worker cannot read costs a D1 query until a compatible record is written.
- Writers carry the duty to normalize destinations and dates (ISO 8601 with an offset).

Risks & Mitigations:

- A migration or a writer change ships in the same release as the reader change it depends on → redirects fail on KV misses until both Workers are deployed; the two rules above make the sequence span releases, and issue #4 follows them for the first migrations.
- A writer stores a non-normalized destination → the record is unservable and logged by link id; the admin Worker (issue #4) and the importer (issue #5) normalize before writing.
- The redirect Worker's read-through write-back can race an admin edit or delete and put the old record back → mitigated by the admin Worker's delayed reconcile, ADR [0014](0014-admin-writes-go-through-services-with-kv-write-through-and-reconcile.md).

Follow-Up Actions:

- The admin Worker (issue #4) writes `link:` and `domain:` records with core's mappers and `LINK_KV_TTL_SECONDS`.

## References

- Issue: #2
- Related ADRs: [0001](0001-cloudflare-only-architecture.md)
