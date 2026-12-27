# Guard CSV dry runs against duplicate random-slug links

Issue: [#27](https://github.com/andrewconnell/slingshot/issues/27)

## Intent

After a confirm is cut off, the documented recovery is to dry-run the same CSV again. A row that creates a link with an empty slug shows as new again, so confirming the new plan creates a second link. The recovery must be safe for every row, because agents and the CLI follow it without inspecting each link.

## Goals

- Refuse an empty-slug create row when a matching link already exists, at the dry run and again at confirm.
- Name the existing link in the refusal, so the user can tell whether the row was already applied.

## Non-goals

- No guard on `POST /api/links`, the `createLink` MCP path, or rows with an explicit slug (`slug_taken` covers those).
- No override flag. An explicit slug is the way to create a deliberate second link.
- No migration and no change to the plan or result shape.

## Approaches

1. **Refuse the row (chosen).** It fits ADR 0022's rule that a refused row never enters the plan, and every surface already shows row errors. A deliberate duplicate needs an explicit slug.
1. **Warn and keep the row.** Deliberate duplicates take no extra work, but a quick confirm still creates the duplicate, every surface needs a new field, and the confirm must know which duplicates the user accepted.
1. **An idempotency key per row.** It needs a new column, and editing the row between dry runs breaks it.

## Design

### Match

A link matches a row when it is on the same domain and has the same destination (as stored, `new URL(x).href`) and the same five UTM values, with an empty cell equal to `NULL`. Other fields, such as title and tags, are ignored. The issue proposed the destination alone; UTM values are included because sharing one page under different UTM tags is a normal reason to have several links to it.

### Dry run

- The check runs with the other cross-row checks, only for create rows with an empty slug, after the domain check.
- A match refuses the row with code `possible_duplicate`, `linkId: null`, `column: null`, and a message that names the existing short URL (the newest one if several match) and says to remove the row or give it a slug.
- Rows are compared with stored links only, not with each other. Two identical empty-slug rows in a new file still create two links.

### Confirm

- `applyBulk` repeats the check immediately before each empty-slug create, because the cut-off confirm may still have been running during the second dry run. A match is refused with the same code and message, and the other rows apply.
- Links this confirm has already created or changed are ignored, so identical rows in one file still apply.
- This adds at most 50 D1 queries to a confirm (a domain lookup and a match for each of `CSV_MAX_FETCHES` creates), within the per-invocation limit.

### Known limits

- If the earlier confirm inserts its link between the new confirm's check and its insert, both links are created. That window is one row's create, at most an OpenGraph fetch of about 5 s.
- If the user edits a row's domain, destination or UTM cells between the two dry runs, or the created link was changed, the row no longer matches.
- If a file with identical empty-slug rows is cut off partway, the rows not yet created are refused too. They need explicit slugs.

### Surfaces and documentation

- REST, `csv_dry_run`, the bulk diff view and the CLI show the refusal through their existing error lists.
- The "not protected from a second create" warnings are removed from the bulk diff view, the CLI's confirm failure message, and the `csv_dry_run` and `bulk_confirm` descriptions. The advice to run the dry run again stays.
- `packages/admin/README.md` and `packages/cli/README.md` describe the new code and the recovery. ADR 0022 is amended with the rule, the confirm check and the added query cost.

## Testing

- **Dry run:** a row applied by an earlier confirm is refused and names the link. Rows that differ in domain, destination or any UTM value are not, nor are rows with an explicit slug. Another account's links never match.
- **Confirm:** a link created after the dry run refuses its row while the rest apply, and two identical rows in one plan both apply.
- **Recovery:** a confirm that fails partway, followed by a second dry run and confirm of the same file, leaves no duplicate.
- **Surfaces:** the diff view and the CLI show the new error, and neither prints the old warning.

## Left to the builder

Where the shared check lives, the exact message wording, and the query's form.
