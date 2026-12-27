# Verify short.io domains that serve tracking pages

Issue: [#42](https://github.com/andrewconnell/slingshot/issues/42)

## Intent

`verify` must give a result the operator can trust before cutover. Today a short.io domain with a tracking integration fails on every link, a rate-limited run records `429` answers as expectations, and reordered UTM parameters are reported as mismatches.

## Goals

- Compare tracking-page links by the URL they redirect to.
- Keep unusable short.io answers from passing as expectations.
- Report query-order differences without failing on them.

## Non-goals

- No change to the redirect Worker or to `import-links`.
- No tolerance for percent-encoding differences, `%20` against `+` included. They still fail.
- No per-link check of the redirect status behind a tracking page. The page hides it.

## Approaches

The import sends `originalURL` unchanged. The redirect Worker's `mergeQuery` (`packages/redirect/src/resolve.ts`) causes the reordering: it removes UTM keys that are also link fields and appends them in a fixed order.

1. **Accept a different order in `verify` (chosen).** Touches the CLI only. `verify` becomes slightly less strict than ADR 0017 says.
1. **Replace UTMs in place in `mergeQuery`.** `verify` stays strict, but the live redirect path changes for every link to fix a difference most destinations ignore.

Keeping short.io's order in the import, as the issue suggests, would not help because the import does not reorder anything.

## Design

### Tracking pages

- Only the short.io probe of `--via` reads a body. For a `200` HTML answer it reads a bounded amount, finds `<meta http-equiv="refresh">`, decodes HTML entities in its URL, and records `{ status: 200, location, metaRefresh: true }`.
- A `200` without a usable refresh URL is recorded as an error, never as a valid answer.
- A `metaRefresh` expectation matches when the other side answers `301`, `302`, `307` or `308` with the same `Location`, under the query-order rule below. This applies to `--via` and `--live`.
- The new field is optional, so `verify-expected.json` stays at version 1 and existing recordings still load.

### Query order

- Two `Location` values match when they differ only in the order of query parameters with different keys. Path, fragment and the raw text of each parameter must be equal, and repeated keys must keep their relative order.
- The report and the console summary count reordered matches and tracking-page matches separately from exact ones. Neither affects the exit code.

### Rate limits

- Both probes retry a `429`: at most 4 attempts, waiting for `Retry-After` when usable, otherwise the existing backoff (`retryDelayMs`: 30 s, 60 s, 120 s).
- A slug that stays limited is recorded as an error. After 3 such slugs in a row the run stops with the existing rate-limit exit code `3` and writes nothing.

### Unusable recordings

- An unusable answer is any recorded error: a timeout, a failed request, a lasting `429` or an unrecognized `200`.
- When more than half of short.io's answers are unusable, `--via` leaves any existing `verify-expected.json` in place, writes the report, says why, and exits `1`.
- Otherwise it records as today, and each error is still a mismatch.

### Warning and documentation

- `inventory` and `verify --via` warn when the domain has a tracking integration, and name the workaround: clear the domain's tracking fields in short.io before verifying.
- `packages/cli/README.md` documents the behavior, the workaround, the retry rules, and a larger `--interval-ms` for big domains.
- ADR 0017 gets an amendment for the relaxed compare and tracking pages.

## Left to the builder

- The body size limit, the names of report fields, and the exact console wording.
