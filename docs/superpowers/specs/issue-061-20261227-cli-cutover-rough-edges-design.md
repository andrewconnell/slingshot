# CLI cutover rough edges

- Issue: [#61](https://github.com/andrewconnell/slingshot/issues/61)
- Status: approved 2026-12-27

## Why

The first two cutovers (#11) hit rough edges in the CLI and its runbook: `inventory` looked hung, `import-links` stopped a `&&` chain over links the domain settings already cover, and an early `verify --discovery` left a negative DNS answer cached. The next cutover must not hit them again.

## Goals

- `inventory` shows that it is working.
- short.io's root link (slug `""`) and catch-all link (slug `*`) no longer fail `import-links` or `verify --via` by themselves.
- The runbook warns about cached DNS answers.

## Non-goals

- Parallel or fewer targeting calls. short.io rate limits, and `inventory` stays sequential.
- Creating or changing the domain's `rootDestination` or `fallback` from the CLI.
- Changing what `inventory` reports, or its exit code.

## Design

### `inventory` progress

Progress goes to stderr, so stdout and the archive stay as they are. Per domain:

- `<host>: listing links` before the link list is read.
- `<host>: <n> links, checking targeting` once the count is known.
- `<host>: <done> of <n> links checked` after every 100 links, and not after the last one.

### `import-links` exit code

- A link with slug `""` or `*` is a "covered" link: the domain's `rootDestination` serves the first and its `fallback` serves the second.
- Covered links stay `skipped` with the reason `invalid-slug` in the console, the counts and `import-report.json`. They do not cause exit `1`. Every other skipped, failed or unparsed link still does. A link with no slug at all (`null`) is not covered.
- When a covered link exists and the Slingshot domain has nothing to serve it, the command prints a warning on stderr and the exit code does not change. The root link needs a `rootDestination` or a redirect `fallback`, because the redirect Worker uses the fallback when no root destination is set. The catch-all needs a redirect `fallback`.

### `verify --via`

- A covered slug is compared on its real answers, not reported as `no imported Slingshot link`. It matches under the same rules as any other slug, so a missing or different `rootDestination` or `fallback` is still a mismatch.
- Slingshot always answers these two with `302`. A short.io `301`, `307` or `308` is therefore a mismatch, and the operator changes the link on short.io or accepts it.
- `--live` needs no change: it already compares recorded answers.

### Runbook (`packages/cli/README.md`)

- Suggest `inventory --domain <host>` for the domains being cut over, and say why a run over every domain is slow.
- Warn not to run `verify --discovery` until `domain attach` has written the records: a public resolver caches the negative answer for up to the zone's SOA minimum (30 minutes on Cloudflare).
- Note that a local resolver can keep the old short.io CNAME for its full TTL, so the document wait of `domain attach` can time out on the operator's machine although the domain is cut over.
- Correct the text on what the import skips, on the `import-links` exit code and on what `--via` reports.

## Approaches

- **Chosen: keep covered links as `skipped` and leave them out of the exit code.** The report format and counts do not change.
- **A new `covered` outcome.** Clearer in the report, but it changes the report's shape for two links per domain.
- **Exit `0` for every skip.** Simplest, but it hides links that answer `404` after cutover.
- **For `verify --via`: leave covered slugs out of the check.** Rejected, because a wrong `rootDestination` or `fallback` would go unnoticed until cutover.

## Left to the builder

- Where the shared "covered slug" helper lives, and the exact wording of the warnings.
