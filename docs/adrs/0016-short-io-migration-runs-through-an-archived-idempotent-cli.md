---
number: "0016"
title: The short.io migration runs through an archived, idempotent CLI
status: Accepted
approval_date: 2026-12-13
---

# The short.io migration runs through an archived, idempotent CLI

## Context

### Problem

Five domains move from short.io to Slingshot, and no link may break. The move must tolerate a failed run, a rate limit and a re-run, and it must say plainly which links and features do not carry over. A one-off script would leave no record of what short.io said, and a half-finished import would be hard to resume or undo.

### Current State

- short.io exposes domains, links, per-link targeting rules and per-link statistics through its API. The statistics host allows 60 requests per minute and answers rate limiting with `429` or `403`.
- Slingshot's REST API (issue [#4](https://github.com/andrewconnell/slingshot/issues/4)) creates links with `source: "shortio-import"`, a `shortioId` and a `createdAt`, refuses a duplicate `shortioId` with `409`, and normalizes URLs, tags and titles on write.
- Slingshot never folds slug case. short.io can serve a domain case-insensitively.
- `click_daily` and `click_breakdown` hold history; `edge` rows belong to the roll-up of issue [#9](https://github.com/andrewconnell/slingshot/issues/9).

### Goals

1. Find every slug and feature that would migrate wrongly before anything is written.
1. Make every write safe to repeat.
1. Keep short.io's own answers, so a later failure or question can be settled from them.
1. Import click history without losing progress to a rate limit.

### Constraints & Considerations

- Security: the archive holds link objects that can carry a link password and the owner's email.
- Technology: the history import needs a daily series, which short.io may not return for every account.
- Operational: statistics are rate limited, so an import takes a long time and will be interrupted.

### Options Considered

**Option 1: a CLI with a read-only inventory, a link import keyed by short.io id, and a probe-gated, resumable history import, all backed by a raw archive (chosen).**

- Summary: `inventory` reports first and writes nothing to Slingshot. `import-links` maps `shortioId` to the existing Slingshot link and creates, patches or skips. `probe-history` checks one link before `import-history` runs, which checkpoints after every link.
- Pros: every step is repeatable; failures leave a usable archive and checkpoint; findings reach the operator before cutover.
- Cons: more commands for the operator to run in order.

**Option 2: a single `migrate` command.**

- Summary: inventory, import and history in one run.
- Pros: one command.
- Cons: an inventory finding or a rate limit in the middle leaves the operator without a clear restart point.

**Option 3: export from short.io as a file and import it with a script.**

- Summary: use short.io's export, then a one-off loader.
- Pros: no API pagination.
- Cons: the export does not carry targeting rules or statistics, and nothing is idempotent.

## Decision

| Item | Description |
| --- | --- |
| Chosen Solution | Option 1 |
| Rationale | Each step is repeatable and leaves a record, so the operator can stop, fix and re-run without guessing what state Slingshot is in |
| Rejected Alternatives | Option 2 (no restart point); Option 3 (loses data and is not repeatable) |
| Key Assumptions | short.io's `displayPath ?? path` is the slug as created. A daily series exists for the accounts being moved, or the breakdowns-only fallback is acceptable |
| Implementation Outline | `packages/cli/src/commands/` (`inventory.ts`, `import-links.ts`, `history.ts`), `packages/cli/src/import/map.ts`, `packages/cli/src/history/transform.ts`, `packages/admin/src/history/service.ts` for `PUT /api/links/{id}/history` |
| Approval | 2026-12-13 |

The rules:

- **Inventory first, read-only.** `inventory` issues only short.io `GET`s and archive writes. Per slug it reports `multi-segment`, `trailing-slash`, `plus`, `leading-dot`, `non-ascii`, `whitespace-or-control`, `percent-encoded`, `invalid-slug`, `misrouted` (core's `parsePath` of the path a browser sends does not return the slug) and `trailing-slash-twin` pairs. Per link and per domain it reports the features Slingshot lacks (passwords, device and geo targeting, A/B splits, cloaking, special pages, click limits, `case-insensitive` domains and others). Any finding exits `1`.
- **Exact-case slugs.** The imported slug is `displayPath ?? path`, because `path` is lowercased on a case-insensitive short.io domain. A case-insensitive domain is an inventory finding, because visitors using another case would get `404`.
- **Idempotent import keyed by `shortioId`.** The import pages through the domain's Slingshot links and maps `shortioId` to the link. An unknown id creates, a known id sends a `PATCH` with only the fields that differ, and equal links are `unchanged`. Comparison uses what Slingshot stores (`new URL(x).href`, cleaned and sorted tags, the 500-character title cut), not short.io's raw text, so a second run writes nothing. Links whose short.io id disappeared are reported as orphans and never deleted. Writes are sequential, and a `POST` is never retried, because a create whose response was lost comes back as `409 shortio_id_taken` and the next run picks it up. After cutover Slingshot is the source of truth, so `import-links` refuses (exit `2`) once the domain has a `verify-report-live.json`: a re-run would overwrite edits made in Slingshot with short.io's stale values. Deleting the file allows an import again on purpose.
- **Skips and warnings** (root and catch-all links no longer fail the run, see [Amendments](#amendments)). A link with no slug, an invalid slug, a non-http destination, an unparsable date, a password or a special page is skipped and the run exits `1`. A skipped link is not on Slingshot, so it answers `404` after cutover unless handled by hand. Other lost features import as a plain redirect with a warning. The import sends `template: null`, so a domain default template adds nothing.
- **Archive before use.** Raw short.io responses are written before anything reads them, atomically, with directories `0700` and files `0600`. The archive can hold link passwords and the owner's email, is in `.gitignore`, and is never shared.
- **Probe-gated history.** `import-history` needs a `history-probe.json` with `ok: true`, written by `probe-history` for one link, unless `--breakdowns-only`. Daily points need a UTC-midnight `x`, distinct dates and a non-negative integer count. Breakdown values are trimmed, cut to 200 characters and summed on duplicates.
- **Resumable and rate-limit aware.** A checkpoint per host is written after each link, so a re-run skips finished links. Statistics requests are paced (`--interval-ms`, default 1100). Retries use `retry-after` or exponential backoff, six attempts for short.io. An exhausted `429` or `403` exits `3` and keeps progress. `--refresh` imports finished links again before cutover.
- **Breakdowns-only fallback.** When the probe finds no daily series, `--breakdowns-only` writes breakdowns and leaves totals in the archive and the report, because `click_daily` has no row for an undated total and inventing a date would corrupt charts. A breakdowns-only run sends no `daily` key, so the API keeps a link's imported daily rows whether or not the checkpoint is found.
- **One writer for imported history.** `PUT /api/links/{id}/history` replaces a link's `source = 'shortio'` rows in one `db.batch`, never touches `edge` rows, and accepts only links with `source = 'shortio-import'`. A body without `daily` leaves the daily rows as they are and replaces only the breakdowns; `daily: []` removes them.

## Consequences

Positive Impacts:

- The operator sees every migration risk before the first write.
- Any step can be repeated, and an interrupted history import resumes.
- The archive settles later questions about what short.io returned.

Trade-Offs:

- Several commands run in order, documented as a runbook in `packages/cli/README.md`.
- A skipped link needs manual handling before cutover.
- A full history import is slow, bounded by short.io's statistics limit.

Risks & Mitigations:

- The archive leaks a link password or an email → files are `0600`, directories `0700`, the directory is gitignored, and the README says never to share it.
- A `--breakdowns-only` run that does not find the checkpoint (another directory, another `--archive-dir`) could wipe imported daily series → it sends no `daily` key, and the API then leaves the daily rows alone.

Follow-Up Actions:

- Confirm the first real inventory for `unparsable-date`, which an empty-string short.io date triggers.

## Amendments

- 2026-12-27, issue [#61](https://github.com/andrewconnell/slingshot/issues/61): short.io's root link (slug `""`) and catch-all link (slug `*`) stay `skipped` but no longer make `import-links` exit `1`, because the domain's `rootDestination` and `fallback` serve them. The import warns when no setting serves one of them: the root link needs a `rootDestination` or a redirect `fallback`, the catch-all link a redirect `fallback`. It still exits `1` when Slingshot serves an earlier import of such a link under another slug.

## References

- Issue: [#5](https://github.com/andrewconnell/slingshot/issues/5)
- PR: [#21](https://github.com/andrewconnell/slingshot/pull/21)
- Code: `packages/cli/`, `packages/admin/src/history/service.ts`
- Related ADRs: [0014](0014-admin-writes-go-through-services-with-kv-write-through-and-reconcile.md), [0017](0017-cutover-verification-through-a-redirect-verify-hostname.md)
