---
number: "0022"
title: CSV bulk edit format and apply
status: Accepted
approval_date: 2026-12-14
---

# CSV bulk edit format and apply

## Context

### Problem

Editing many links one field at a time is slow, and ADR [0020](0020-bulk-changes-are-stored-dry-run-plans.md)'s filter operations cover only four changes. The design asks for bulk edit by CSV (issue [#7](https://github.com/andrewconnell/slingshot/issues/7)): export the links, edit them in any spreadsheet, dry-run the edited file to see a diff, and confirm, with rows whose links changed since refused. Spreadsheets reformat values on open and save (dates, leading zeros, booleans, encodings), a CSV cell can carry a formula that runs when someone opens the file, and an edited file can be large.

### Current State

- Bulk changes are stored dry-run plans in `bulk_plan`, confirmed once by `planId` and `digest` through `applyBulk`, which writes each item with `updateLink` and an `updated_at` guard (ADR 0020).
- `createLink` and `updateLink` are the only link writers, and the REST zod schemas define every valid value (ADR [0014](0014-admin-writes-go-through-services-with-kv-write-through-and-reconcile.md)).
- A Workers Paid invocation allows 1,000 D1 queries and 1,000 KV operations. The MCP SDK refuses a request body over 4 MiB.
- An OpenGraph fetch takes up to 5 s (ADR [0015](0015-outbound-opengraph-fetching-policy.md)).

### Goals

1. An export opened and saved in Excel or Google Sheets reads back unchanged.
1. Nothing is written before the user confirms the diff, and the confirm applies exactly that diff.
1. A link changed after the export, or after the dry run, is refused, never overwritten.
1. Rows can change links and create new ones; a row missing from the file changes nothing.
1. A cell never becomes a spreadsheet formula on export.
1. The same flow over REST, MCP and the CLI.

### Constraints & Considerations

- A confirm runs in one invocation, so its size is bounded by the per-invocation limits and by the OpenGraph fetches new links and changed destinations make.
- Slugs are case-sensitive, and a slug is never folded.
- Security: the CSV is untrusted text, and an exported file can be opened by anyone it is shared with.

### Options Considered

**Option 1: a CSV import that writes directly.**

- Summary: upsert each row by id when the file is posted.
- Pros: one call.
- Cons: no diff before writing, against the design's dry-run rule; a spreadsheet's silent reformatting would be written.

**Option 2: a CSV plan table and confirm endpoint of its own.**

- Summary: store CSV dry runs apart from `bulk_plan`, with their own confirm.
- Pros: CSV plans can differ freely from filter plans.
- Cons: a second plan store, digest, claim, prune and confirm path, and a second confirm tool, for the same rules.

**Option 3: a CSV dry run that stores a `bulk_plan`, confirmed by `bulk_confirm` (chosen).**

- Summary: the dry run validates every row, stores the changes and new links as plan items with the `updated_at` each row saw, and the existing confirm applies them.
- Pros: one plan store, one confirm path and one confirm tool; the bulk diff view shows both kinds of plan; ADR 0020's guarantees (single use, digest, 15 minutes, per-row guard) hold as they are.
- Cons: plan items become a union, and the confirm result gains nullable fields for refused creates.

## Decision

| Item | Description |
| --- | --- |
| Chosen Solution | Option 3 |
| Rationale | CSV apply is ADR 0020's flow with rows as the source of the plan, so it reuses the plan store, the confirm and its guarantees |
| Rejected Alternatives | Option 1 (writes without a diff); Option 2 (a second copy of the plan machinery) |
| Key Assumptions | 100 plan items and 25 OpenGraph fetches fit one confirm. A CSV is at most 1 MiB of text |
| Implementation Outline | `packages/admin/src/csv/` (`codec.ts`, `columns.ts`, `diff.ts`, `service.ts`, `schemas.ts`); plan items and `applyBulk` in `src/bulk/`; routes in `src/api/bulk.ts`; tools in `src/mcp/tools/csv.ts`; `slingshot csv` in `packages/cli/src/commands/csv.ts` |
| Approval | Pending |

The rules:

- **Format (RFC 4180).** UTF-8 and commas. The export starts with a byte order mark (Excel needs it to read UTF-8) and ends every record with CRLF. Input accepts CRLF or LF, strips one leading byte order mark, skips a record whose cells are all empty, and requires every other record to have the header's field count. A carriage return outside a quoted cell, a quote inside an unquoted cell, text after a closing quote, and an unterminated quoted cell are syntax errors. A cell is quoted when it contains `,`, `"`, CR or LF, or has leading or trailing whitespace; `"` doubles.
- **Formula guard that round-trips.** On export, a cell that starts with `=`, `+`, `-`, `@`, a tab, CR or `'` gets one leading `'`. On input, one leading `'` is removed from every data cell. A value that really starts with `'` is exported as `''…` and reads back unchanged.
- **Header and rows.** The first record is the header, with exact lowercase column names. `id` is required. An unknown or repeated column is `400 invalid_csv`, like a syntax error. Every other column may be left out, and a left-out column is never changed. Row numbers are spreadsheet rows: the header is row 1, every record counts once (blank ones too), and a multi-line quoted cell is one row.
- **Columns.** In export order:

  | Column | Value | Edit |
  | --- | --- | --- |
  | `id` | link id | key; empty means a new link |
  | `short_url` | `shortUrl` | read-only, ignored |
  | `domain`, `slug`, `destination` | as the API | required, never empty on an existing link |
  | `title` | `title` | empty is `null` |
  | `status` | `301`, `302`, `307` or `308` | required on an existing link |
  | `tags` | tags sorted and joined by `\|`, with `\|` and `\` inside a tag escaped by `\` | empty is no tags |
  | `utm_source`, `utm_medium`, `utm_campaign`, `utm_term`, `utm_content` | `utm.*` | empty is `null` |
  | `starts_at`, `expires_at` | ISO 8601, as the API returns it | empty is `null` |
  | `expired_destination` | URL | empty is `null` |
  | `og_passthrough` | `true` or `false`, read case-insensitively, so a spreadsheet's `TRUE` works | required on an existing link |
  | `og_title_override`, `og_description_override`, `og_image_override`, `og_site_name_override` | `ogOverrides.*` | empty is `null` |
  | `source`, `created_at` | as the API | read-only, ignored |
  | `updated_at` | as the API | read-only guard |

- **Values.** Every cell is checked by the zod schema of the matching REST body field, so a cell a spreadsheet reformatted (an `expires_at` of `12/13/2026`) is a row error that names the column, never a silent change. A cell is compared with the link's in export form: URLs as their `href`, dates as ISO, tags as a sorted set, everything else exactly, slug case included.
- **Changes.** A row with an `id` changes that link. It is refused as `invalid_value` (not a link id), `duplicate_id` (an earlier row has the id), `not_found` (not a link of the account), or `stale` (its non-empty `updated_at` differs from the link's: the link changed after the export). A file without the `updated_at` column, or with an empty cell, has no stale guard for that row. The plan item carries only the changed fields as an `updateLink` input with PATCH semantics, so a changed destination refetches OpenGraph data.
- **New links.** A row without an `id` creates a link. Only `domain` and `destination` are required; only non-empty cells are read, an empty cell takes the API default, and an empty `slug` means a random slug picked at confirm (no short URL in the diff). The create uses `template: null`, so the diff shows exactly what is created, `openGraph: 'fetch'`, and `source: 'created'` at confirm.
- **Cross-row checks.** For each row that passed its own checks, in row order: the target domain is the account's (`unknown_domain`), a new slug position is free and not claimed by an earlier row of the file (`slug_taken`; claims are per domain id and slug, case-sensitive), a new link with an empty slug does not repeat a link the domain already has with the same destination and UTM values (`possible_duplicate`, see [Amendments](#amendments)), the link does not redirect to its own short URL (`destination_loops`), and its schedule holds (`invalid_schedule`). Swapping two links' slugs in one file is therefore refused, and takes two applies.
- **Errors never enter the plan.** Each refused row is listed with its row, link id (`null` for a new link), column (`null` for a cross-row check) and code, sorted by row. A structural problem (syntax, header, a limit) stores nothing.
- **No deletes.** A link whose row is missing from the file is left alone.
- **The stored plan.** A CSV plan is a `bulk_plan` row with `operation_json` `{"kind":"csv"}` and `filter_json` `{}`. Plan items are a union: an update item keeps ADR 0020's shape (`{ id, updatedAt, shortUrl, input }`) plus `row`, and a create item is `{ create: true, row, shortUrl, input }`. The digest is ADR 0020's formula with the `csv` operation, and a filter plan's items have no `row` or `create` key, so filter-plan digests are unchanged.
- **Confirm.** `bulk_confirm` / `POST /api/bulk/{planId}/apply`, as in ADR 0020. A create item runs `createLink(ctx, { ...input, source: 'created' }, { batchId: planId })`, so its `change_log` row carries the plan id like an update's. Result rows carry `row` for a CSV plan. A refused create has `linkId: null`, and `shortUrl: null` when its slug was to be random; it keeps the write's own code (for example `slug_taken` when another writer took the slug after the dry run). A create with an empty slug is checked for `possible_duplicate` again right before it is written, ignoring the links this confirm wrote.
- **Limits.** All are checked before anything is stored:

  | Limit | Value | Refusal |
  | --- | --- | --- |
  | CSV text (`CSV_MAX_CHARS`) | 1,048,576 characters | `400 invalid_request` |
  | Data records (`CSV_MAX_ROWS`) | 1,000 | `400 too_many_rows` |
  | Plan items, changed links plus new links (`BULK_MAX_LINKS`) | 100 | `400 too_many_changes` |
  | Plan items that fetch OpenGraph, new links plus changed destinations (`CSV_MAX_FETCHES`) | 25 | `400 too_many_fetches` |
  | Links in one export (`CSV_EXPORT_MAX_LINKS`) | 1,000 | `400 too_many_links` |

  Why: 1 MiB of text stays under the MCP SDK's 4 MiB body limit in any encoding. The dry run reads all rows' links in one query (`json_each`) and makes D1 checks only for rows that change or create a link. A confirm costs at most 6 D1 queries and 8 KV operations per update (ADR 0020) and at most 9 D1 queries (two of them the `possible_duplicate` check of an empty slug) and 2 KV operations per create, so 100 items stay under the per-invocation limits. An OpenGraph fetch takes up to 5 s, so 25 keep a confirm near two minutes. The 100 and 25 limits count rows that passed their own checks, before the cross-row checks, so a file near a limit can be refused although some of its rows would have been refused anyway.
- **Surface.** REST: `GET /api/bulk/export` (`bulkExport`, `text/csv; charset=utf-8`, `Content-Disposition: attachment; filename="slingshot-links.csv"`, the search filters as the query) and `POST /api/bulk/csv/dry-run` (`bulkCsvDryRun`, body `{ csv }`). MCP: `csv_export` and `csv_dry_run`, both read-only; `csv_dry_run` opens the bulk diff view (ADR [0021](0021-mcp-apps-are-self-contained-views-served-by-the-admin-worker.md)). CLI: `slingshot csv export --out <file>`, `slingshot csv dry-run <file>` and `slingshot csv confirm <planId> <digest>`. The CLI has no prompt: the dry run prints the diff and the exact confirm command, and the confirm waits up to 180 s.

## Consequences

Positive Impacts:

- A spreadsheet round trip reads back unchanged, and a value a spreadsheet changed shows in the diff or as a row error.
- Nothing is written before the confirm, and a link changed after the export or the dry run is refused.
- Filter plans and CSV plans share one store, one confirm, one result shape and one view.
- An exported file opened in a spreadsheet runs no formula.

Trade-Offs:

- Edits over 100 changed or new links, or over 25 OpenGraph fetches, take several files.
- A slug swap takes two applies.
- Deleting links by CSV is not supported.
- The bulk confirm result's `linkId` and `shortUrl` became nullable for refused rows, a change to the `BulkResult` contract.

Risks & Mitigations:

- Excel turns numeric- or date-looking slugs into other values (`007` becomes `7`) → the dry run shows it as a slug change; the README tells users to check the diff before confirming.
- A file saved in another encoding shows U+FFFD in the diff → the README says to save as "CSV UTF-8" in Excel.
- Google Sheets may strip a value's leading apostrophe on import, so a value that really starts with `'` can lose it → listed for a manual check in the PR; the diff shows it.
- A confirm cut off by the client (the CLI's 180 s, or a view's timeout) may still be running → the README and the view say to run the dry run again to see what changed, and rows that already created a link are refused.
- A user deletes the `updated_at` column or empties its cells → those rows have no stale guard, and an edit made after the export is overwritten if the user confirms it (the diff still shows it); the README says to keep the column.

Follow-Up Actions:

- Check a round trip through Excel and Google Sheets by hand.

## Amendments

- 2026-12-27, issue [#27](https://github.com/andrewconnell/slingshot/issues/27) (duplicate random-slug links). The decision is unchanged; the cross-row checks, the confirm, its query cost and one Risk were updated in place. What changed:
  - **An empty-slug create that repeats a link is refused.** After a cut-off confirm, the same file dry-run again showed such a row as new, and each confirm added a link. It is now refused as `possible_duplicate`, naming the newest matching link. An explicit slug is the way to create a second link on purpose.
  - **The match is domain, destination and the five UTM values.** The same page under different UTM tags is a normal reason to have several links, so the destination alone would refuse valid rows.
  - **The confirm checks again.** The cut-off confirm may still be running during the second dry run. If it creates its link between the new confirm's check and create of the same row (at most an OpenGraph fetch, about 5 s), both links are still created.
  - **Rejected: a warning** that keeps the row in the plan (a quick confirm still creates the duplicate, and every surface needs a new field), **and an idempotency key per row** (a new column, and editing the row breaks it).

## References

- Issue: [#7](https://github.com/andrewconnell/slingshot/issues/7)
- PR: [#25](https://github.com/andrewconnell/slingshot/pull/25)
- Design: `docs/superpowers/specs/issue-1066-20261212-slingshot-shortlinks-design.md` (sections "Bulk edit by CSV" and "REST API")
- Code: `packages/admin/src/csv/`, `packages/admin/src/bulk/schemas.ts`, `packages/admin/src/bulk/service.ts`, `packages/cli/src/commands/csv.ts`
- Related ADRs: [0014](0014-admin-writes-go-through-services-with-kv-write-through-and-reconcile.md), [0015](0015-outbound-opengraph-fetching-policy.md), [0020](0020-bulk-changes-are-stored-dry-run-plans.md), [0021](0021-mcp-apps-are-self-contained-views-served-by-the-admin-worker.md)
