# MCP Apps and CSV Bulk Edit Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add CSV bulk edit (export, edit anywhere, dry-run diff, confirm; rows changed since the diff are refused) over REST, MCP and the CLI, and four MCP Apps inside the MCP client: a link editor with an OpenGraph preview, a stats chart that marks the short.io cutover date, a bulk change diff with a confirm button that writes nothing before confirm, and a not-found report with a one-click "create a link for this path".

**Architecture:** CSV apply reuses #6's stored dry-run plans (`bulk_plan`, ADR 0020): the CSV dry run validates every row, stores the changes and new links as plan items with the `updated_at` each row saw, and the existing `bulk_confirm` / `POST /api/bulk/{planId}/apply` applies them through `updateLink` and `createLink`, refusing rows whose link changed. The MCP Apps follow SEP-1865 (stable `2026-01-26`): each app is one `ui://slingshot/<view>.html` resource (`text/html;profile=mcp-app`) linked from tools by `_meta.ui.resourceUri`. Each view is framework-free browser TypeScript in `packages/admin/apps/`, speaking the MCP Apps postMessage protocol through a small bridge of our own (checked against the official `AppBridge`), bundled by esbuild into a gitignored generated module that the Worker serves. Views read and write only through MCP tools; they never fetch.

**Tech Stack:** As #6 (`agents` 0.36.0 stateless `createMcpHandler`, `@modelcontextprotocol/server` 2.4.0, `@hono/zod-openapi` 1.6.4, zod 4.6.6, `@cloudflare/vitest-plugin` 1.11.3 with istanbul, Vitest 5.1.2, TypeScript 7.0.2), plus esbuild 0.28.2 (already locked; now an admin devDependency) and two test-only admin devDependencies: `@modelcontextprotocol/ext-apps` 2.0.4 (exact; conformance test and constants only, never bundled) and `happy-dom` ^21.0.4. Verified 2026-12-13 from the npm tarballs and the ext-apps repo's `specification/2026-01-26/apps.mdx`: a hand-written view completed `ui/initialize`, received `tool-input`/`tool-result`, made a `tools/call` and sent `size-changed` against `AppBridge` 2.0.4 with `@modelcontextprotocol/client` 2.4.0. Cloudflare docs the same day: 1,000 D1 queries and 1,000 KV operations per invocation, 10,000 subrequests (Paid); `[build] command` runs on `wrangler dev` and `wrangler deploy` (and `wrangler types`).

**Spec:** `docs/superpowers/specs/issue-1066-20261212-slingshot-shortlinks-design.md`, sections "MCP server and MCP Apps", "Bulk edit by CSV", "REST API" (bulk export, bulk apply), "Click history import → Known limits" (charts mark the cutover date), "Data model", "Storage", "Admin Worker → Auth". Issue: #7. Branch `issue-007-mcp-apps-csv` from `main` (2512f26).

**Builds on (read the code, not this summary):** `packages/admin/src/mcp/` (`ToolRegistrar`, `MCP_REGISTRARS`, `SERVER_INSTRUCTIONS`, `toolResult`, `runTool`, `plural`, 28 tools), `src/bulk/` (`dryRunBulk`, `applyBulk`, `planDigest`, `BULK_MAX_LINKS`, `PlanItem`), `src/links/write.ts` (`createLink`, `updateLink` with `{ expectUpdatedAt, batchId }`, `checkSchedule`, `checkNoLoop`, `slugTaken`), `src/links/read.ts` (`LINK_COLUMNS`, `LINK_FROM`, `linkFilterSql`, `rowFromD1`, `toLink`), `src/og/fetch.ts`, `src/stats/service.ts`, `src/api/*.ts`; admin test helpers (`newAccount`, `callApi`, `createLinkViaApi`, `seedLinks`, `seedDaily`, `seedNotFound`, `callTool`, `listTools`, `EXPECTED_TOOLS`, `mockFetch`); the CLI's `COMMANDS`/`USAGE`, `Deps`, `SlingshotClient`, `parseOptions`, `EXIT`.

## Global Constraints

- Public repo, MIT. No Cloudflare account, zone, D1 or KV id, route, `zone_name` or instance hostname in any tracked file; Wrangler ids stay `PLACEHOLDER_SET_BY_BOOTSTRAP`. Never link into the private `andrewconnell.com` repo. Tests and docs may use `example.test`, `*.example.net`, `www.example.com`, `links.example.com` and the spec's domains (`aconn.me`).
- No task runs `wrangler deploy`, `wrangler versions …`, `wrangler secret …`, anything with `--remote`, `npm publish`, or changes GitHub, npm or Cloudflare settings. Tests never reach the network (`test/no-network.ts` in admin, `test/setup.ts` in the CLI); outbound fetches are mocked with `mockFetch` / `fakeFetch`.
- No new Worker binding, var, secret, Durable Object or D1 migration. `wrangler.toml` changes only by the `[build]` section of Task 5, so `worker-configuration.d.ts` does not change and the admin deploy workflow needs nothing new.
- Slugs are case-sensitive everywhere: never lowercase or fold a slug in CSV parsing, diffing, claims, views or the not-found create action. Hostnames are normalized with `parseHostnameInput`.
- TypeScript only, `strict: true`, erasable syntax only. Outside data (CSV text, tool results in views, `postMessage` data, JSON bodies) is `unknown` and narrowed. `any` only with a `// reason:` comment. No `.js` file is tracked; the generated `*.gen.ts` is gitignored, so `scripts/typescript-only.mts` needs no allowlist entry.
- Coverage stays 100 in every package. Admin Worker code: istanbul in the Workers pool (`/* istanbul ignore next -- @preserve */` only on a genuinely unreachable guard, with a comment). Admin browser views: istanbul in the apps project (`vitest.apps.config.mts`, happy-dom), same rule. CLI: v8 as today.
- Admin rules from #4/#6: routes in `register<Resource>Routes(app)` modules with `createRoute`; write bodies `required: true`, `application/json`, `z.strictObject` from `@hono/zod-openapi`; every route sets `Cache-Control: no-store`; errors thrown as `ApiFailure`; every query account-scoped; MCP tool inputs are `z.strictObject` with JSON numbers; tool results through `toolResult`/`runTool`; every tool has `annotations.readOnlyHint`; logs carry fixed messages and names only, never request content. Link writes go only through `createLink`/`updateLink` (`.claude/rules/WORKERS.md`).
- Views are untrusted-input renderers: every interpolated value goes through the escaping `html` tag (Task 4); an `<img>` is rendered only for a `data:image/(png|jpeg|gif|webp);base64,` URL; views make no network request (the default MCP Apps CSP has `connect-src 'none'`).
- No workflow file changes. If one must, ADR 0007/0008 apply (SHA pins, `actions.lock`, both workflow lints, `npm run actions:lock:verify`).
- ADRs 0001–0020 are taken. This plan writes 0021 and 0022 from `docs/adrs/0000-adr-template.md` with `status: Proposed`, an empty `approval_date:` and the Approval row `| Approval | Pending |`, without asking (ledger ruling R0), and updates 0015, 0019 and 0020.
- Markdown prose unwrapped (one line per paragraph); ordered lists `1.` on every item; a domain or URL in prose that is not a link is inline code.
- Commits: Conventional Commits, title at most 50 characters, no emoji, bullet body (lowercase first, wrapped at 72), footer `related #7` (`closes #7` only on Task 10's commit), then `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Commit with `git commit --no-gpg-sign`.
- Every task ends green on, as applicable: `npm run typecheck`, `npm test`, `npm run test:coverage -w packages/admin` (and `-w packages/cli` in Task 9), `npm run typecheck:scripts`, `npm run test:scripts`.

## Decisions this plan makes (check before executing)

1. **Scope.** In: CSV export, CSV dry run and confirm (REST, MCP, CLI); the four MCP Apps; the cutover marks in stats; the OpenGraph image preview the editor needs. Out: writing analytics or health data (#9), discovery documents (#8), cutovers (#10–#12), deleting links by CSV (a row missing from the CSV is left alone), templates in CSV rows, and `ui/update-model-context` / `ui/message` from views.
1. **MCP Apps wire format** (SEP-1865 `2026-01-26`, ext-apps 2.0.4): resources `ui://slingshot/<view>.html` with MIME `text/html;profile=mcp-app`; tools carry `_meta: { ui: { resourceUri, visibility? }, "ui/resourceUri": <uri> }` (the flat key is deprecated but still read by older hosts, and the official `registerAppTool` writes both); resource contents and listing carry `_meta.ui.prefersBorder: true` and no `csp`, because the spec's restrictive default (`script-src`/`style-src 'self' 'unsafe-inline'`, `img-src 'self' data:`, `connect-src 'none'`) is all the views need. UI tools are registered for every client (the stateless server never sees the client's `io.modelcontextprotocol/ui` capability after `initialize`; the spec allows it), and every tool keeps its text result.
1. **Which tool opens which view:**

   | View | URI | Opened by | Writes through |
   | --- | --- | --- | --- |
   | Link editor | `ui://slingshot/link-editor.html` | new `open_link_editor` | `create_link`, `update_link`; reads `preview_open_graph` (app-only) |
   | Stats chart | `ui://slingshot/stats.html` | `get_stats` | nothing; re-reads `get_stats` for a new range |
   | Bulk diff | `ui://slingshot/bulk-diff.html` | `bulk_dry_run`, `csv_dry_run`, `bulk_confirm` | `bulk_confirm`, only on the Confirm click |
   | Not-found report | `ui://slingshot/not-found.html` | `not_found_report` | `create_link` |

   `get_link`, `create_link` and `update_link` stay UI-free, so an agent's own lookups do not pop up editors.
1. **Our own view bridge, not ext-apps' `App`.** Bundling `App` pulls zod and the MCP client into every view: measured 649 KB minified, 147 KB gzipped per view, four times over in the Worker bundle and in every `resources/read`. The views need ten messages (`ui/initialize`, `ui/notifications/initialized`, `tool-input`, `tool-result`, `tool-cancelled`, `host-context-changed`, `size-changed`, `tools/call`, `ping`, `ui/resource-teardown`), and the spec says no SDK is needed. A conformance test runs our bridge against ext-apps' own host `AppBridge`, which is a devDependency only (pinned exact), so a protocol mismatch fails CI.
1. **Build.** `packages/admin/build-apps.mts` bundles each `apps/<view>/main.ts` with esbuild (IIFE, browser, es2022, minified), inlines it with `apps/shared/style.css` into one HTML document per view, and writes the gitignored `src/mcp/apps/views.gen.ts` (`VIEW_HTML`). `npm run apps:build -w packages/admin` runs first in admin `typecheck`, `test` and `test:coverage`, and as wrangler's `[build] command` (with `watch_dir = "apps"`), so the deploy workflow builds it inside `wrangler deploy` with no workflow change. No `.js` file is tracked and no allowlist entry is needed.
1. **Testing the views.** A second Vitest project (`vitest.apps.config.mts`, environment `happy-dom`, istanbul, thresholds 100) covers `apps/**/*.ts`; `happy-dom` is a test-only devDependency because the views' glue (event delegation, rendering, size reports) needs a DOM to reach 100%. Pure parts (narrowing, diff grouping, chart buckets) are tested without the DOM. The Worker project tests serving: resources, `_meta`, and that each document is self-contained.
1. **Rendering** is string templates through an escaping `html` tagged template and `innerHTML` of that output only; no framework. Values from tool results (titles, OG text, not-found paths, referrer hosts, tags) are always escaped.
1. **OpenGraph preview image.** The default CSP blocks remote images and `resourceDomains` handling is host-dependent, so the new app-only tool `preview_open_graph` (REST `GET /api/og-preview`) fetches the image server-side under ADR 0015's policy (every hop checked, manual redirects at most 5, 5 s) for `image/png`, `image/jpeg`, `image/gif` and `image/webp` only, at most 512 KiB (`OG_IMAGE_MAX_BYTES = 524288`), and returns it as a `data:` URL that is never stored. SVG is refused (`not_image`).
1. **`open_link_editor`** is model-visible and read-only: input `{ id?, destination?, domain? }`, result `{ link, prefill, domains }`. Like `get_link` by short URL (ADR 0019), its REST equivalent is the existing `GET /api/links/{id}` plus `GET /api/domains`, so it adds no REST operation.
1. **The editor writes like the API.** Create sends `create_link` without `template` (the domain's default template applies, as `POST /api/links` does; the saved link is shown after). Edit sends `update_link` with only the fields the user changed. `update_link` has no `updated_at` guard today, and the editor does not add one: a concurrent edit to a field the user did not touch is kept.
1. **Cutover date, derived.** `Stats` gains `cutovers: [{ domain, date }]`: per domain of the links in scope whose links have `shortio` daily rows, the first day with `edge` clicks (clicks > 0), all-time, ordered by date then domain. The chart marks those inside its range. No column, no migration and no operator step; the redirect Worker records no events for a domain before its DNS moves (verification traffic records none), so the first `edge` day is the cutover. Until #9's roll-ups write `edge` rows the list is empty.
1. **Chart.** At most 180 bars: bucket size `ceil(days / 180)` days, buckets contiguous from `from`, the last one possibly shorter; each bar stacks `shortio` under `edge`.
1. **CSV format (RFC 4180).** UTF-8; comma; export ends every record with CRLF and starts with a BOM (Excel needs it to read UTF-8); input accepts CRLF or LF, strips one leading BOM, ignores a record whose cells are all empty, and requires every other record to have the header's field count. A cell is quoted when it contains `,`, `"`, CR or LF or has leading or trailing whitespace; `"` doubles. Formula guard (CSV injection) that round-trips: on export a cell starting with `=`, `+`, `-`, `@`, tab, CR or `'` gets one leading `'`; on input one leading `'` is removed. Header row required with exact lowercase names; `id` required; an unknown or repeated column is `400 invalid_csv`; other columns may be omitted (an omitted column is never changed). `row` numbers are spreadsheet rows: the header is row 1, every record (blank ones too) counts once, a multi-line quoted cell is one row.
1. **CSV columns** (export order; 24):

   | Column | Value | Edit |
   | --- | --- | --- |
   | `id` | link id | key; empty = new link |
   | `short_url` | `shortUrl` | read-only, ignored |
   | `domain`, `slug`, `destination` | as the API | required (never empty) |
   | `title` | `title` | empty = `null` |
   | `status` | `301`/`302`/`307`/`308` | required |
   | `tags` | tags joined by `\|`; `\|` and `\` inside a tag escaped with `\` | empty = no tags |
   | `utm_source`, `utm_medium`, `utm_campaign`, `utm_term`, `utm_content` | `utm.*` | empty = `null` |
   | `starts_at`, `expires_at` | ISO 8601 as the API returns it | empty = `null` |
   | `expired_destination` | URL | empty = `null` |
   | `og_passthrough` | `true`/`false` (input case-insensitive, so Excel's `TRUE` works) | required |
   | `og_title_override`, `og_description_override`, `og_image_override`, `og_site_name_override` | `ogOverrides.*` | empty = `null` |
   | `source`, `created_at` | as the API | read-only, ignored |
   | `updated_at` | as the API | read-only guard: a non-empty cell that differs from the link's is `stale` |

   Values are validated by the same zod schemas as the REST bodies; a cell a spreadsheet reformatted (a date such as `12/13/2026`) is a row error naming the column.
1. **CSV plans reuse `bulk_plan`.** `operation_json` is `{"kind":"csv"}` and `filter_json` is `{}`. `PlanItem` becomes a union: update items keep ADR 0020's shape (`{ id, updatedAt, shortUrl, input }`, now with an optional `row`), and create items are `{ create: true, row, shortUrl, input }`, so filter plans hash exactly as before. Confirm stays `bulk_confirm` / `POST /api/bulk/{planId}/apply`; `applyBulk` applies a create item with `createLink(ctx, { ...input, source: 'created' }, { batchId: planId })`. `BulkResult` rows gain an optional `row`; a refused create has `linkId: null` (and `shortUrl: null` for a random slug).
1. **CSV dry-run semantics** follow ADR 0020: errors are per row and never enter the plan; the rest is the plan. A structural problem (syntax, header) is `400 invalid_csv` and stores nothing. Creates use `template: null` (the diff shows exactly what is created), `openGraph: 'fetch'`, `source: 'created'`; an empty `slug` means a random slug picked at confirm (`shortUrl: null` in the diff). Updates use the PATCH semantics (`openGraph` absent = `auto`, so a changed destination refetches OpenGraph). Slug claims within one CSV are tracked per `domain id + slug` (case-sensitive); a swap of two slugs in one CSV is refused (`slug_taken`) and must be done in two applies.
1. **Limits.** CSV text at most 2,097,152 characters (`CSV_MAX_CHARS`) and 1,000 data records (`CSV_MAX_ROWS`, `400 too_many_rows`); a plan at most 100 items (`BULK_MAX_LINKS`, `400 too_many_changes`) and at most 25 items that fetch OpenGraph (creates plus destination changes, `CSV_MAX_FETCHES`, `400 too_many_fetches`); export at most 1,000 links (`CSV_EXPORT_MAX_LINKS`, `400 too_many_links`). Why: the dry run loads all rows' links in one query (`json_each`) and runs D1 checks only for plan items (about 2 each); a confirm costs at most 6 D1 queries and 8 KV operations per update (ADR 0020) and 7 D1 queries (domain, up to 5 slug checks, insert batch) and 2 KV operations per create, so 100 items stay under the 1,000-per-invocation limits; an OpenGraph fetch takes up to 5 s, so 25 keep a confirm's worst case near two minutes (a client that disconnects may cancel the rest, which ADR 0020's mid-confirm rule covers).
1. **CSV REST and MCP surface.** `GET /api/bulk/export` (operationId `bulkExport`, `text/csv; charset=utf-8`, `Content-Disposition: attachment; filename="slingshot-links.csv"`, the search filters as query), `POST /api/bulk/csv/dry-run` (`bulkCsvDryRun`, body `{ csv }`), and `GET /api/og-preview` (`previewOpenGraph`). MCP: `csv_export`, `csv_dry_run`, `open_link_editor` and `preview_open_graph` (visibility `["app"]`), all `readOnlyHint: true`. Tools 28 → 32; REST operations 28 → 31.
1. **CLI.** `slingshot csv export --out <file> [--domain] [--tag] [--q]`, `slingshot csv dry-run <file>`, `slingshot csv confirm <planId> <digest>`. No interactive prompt (Deps has no stdin): the dry run prints the diff and the exact confirm command, so the user confirms the plan they saw. Exit codes: `dry-run` 1 when any row has an error, `confirm` 1 when any row is refused, else 0. `--out` is required because `Deps.out` writes lines and would add a newline to the file.
1. **ADRs.** 0021 "MCP Apps are self-contained views served by the admin Worker" (Decisions 2–8); 0022 "CSV bulk edit format and apply" (Decisions 13–17); ADR 0020 amended (plan items union, `createLink` `batchId`, CSV reuse); ADR 0015 amended (image fetch); ADR 0019 follow-up marked done.

### Pre-flight amendments

Controller rulings, binding; each overrides the task text it names. Scan: `.superpowers/plan-drafts/issue-007-preflight.md` (outside the tree).

- **P1 (Task 6, Decision 11):** the cutover is the domain's first edge day: the earliest `edge` day (clicks > 0) over all links of each domain that has an in-scope link with `shortio` rows. Use distinct column aliases (e.g. `cutover`), never a bare `date` in `HAVING` (it resolves to the column). Add a test where another link on the same domain was clicked earlier than the charted link. Docs say "the domain's first edge day".
- **P2 (Task 1):** `toLink` sorts tags, so the export's tags cell is `a\|x|b`; the README says tags are exported sorted.
- **P3 (all tasks):** MCP SDK 2.4.0 answers input-validation failures as `isError` results, not `rpcError`; bad-input tool tests assert `isError` and the text `Input validation error`.
- **P4 (Task 4):** exclude `apps/test/build.test.ts` from `tsconfig.apps.json`; include it in `tsconfig.node.json` (which sets `allowImportingTsExtensions: true`).
- **P5 (Task 4/5):** add a tested `startView(win, name, spec)` in `apps/shared/mount.ts`; each `apps/<view>/main.ts` is that one call; exclude `apps/*/main.ts` from coverage, as the CLI excludes `src/bin.ts`.
- **P6 (Task 5):** `build.test.ts` asserts `Object.keys(VIEWS).sort()`, not a hard-coded list; the temp-dir cases create their own `shared/style.css`.
- **P7 (Task 5):** not-found `path` values may come with or without a leading `/` (the redirect Worker records none; tests seed `/old`): strip one leading `/` before `isValidSlug`; test both forms; ADR 0021 and the README state the format for #9.
- **P8 (Tasks 7, 9):** a confirm can take about 2 minutes. The CLI's `confirmPlan` uses a 180 s signal; the bridge's `callTool` takes `timeoutMs` and bulk-diff passes 180000; a timeout on confirm shows "may still be running" with no Confirm button; the README covers a cut-off confirm.
- **P9 (Task 8):** the editor's status and passthrough start unset ("Default" options) and are sent only when the user sets them, so the domain template's defaults apply on create.
- **P10 (Task 3):** for create rows only `domain` and `destination` are required: `createInputOf` parses only non-empty cells (empty means the API default; empty `slug` means random); the 100 limit counts plan items, not field changes. Add tests.
- **P11 (Task 1):** test `exportCsv` with `?domain=not%20a%20host` → 200 with the header line only.
- **P12 (Tasks 3, 9, 10):** `CSV_MAX_CHARS = 1048576` (stays under the MCP SDK's 4 MiB request body limit); the README states it.
- **P13 (Task 4):** add `apps/test/no-network.ts` setup for the apps project that stubs `fetch`/XHR to throw, disable happy-dom file loading, and assert a render makes no fetch.
- **P14 (all tasks from 4):** focused runs use `npx vitest run [-c vitest.apps.config.mts] <filter>` in `packages/admin`, not `npm test -- <filter>`.
- **P15 (Task 5):** add `_meta?: any` (with a `// reason:`) to `listTools`' tool type and `listResources`/`readResource` helpers to `test/helpers/mcp.ts`; Tasks 6–8 use them.
- **P16 (Task 2):** service-level tests collect `waitUntil` promises and await them; share a `collectingCtx` helper through `test/helpers/api.ts`.
- **P17 (Task 8):** no duplicate encoder: `base64url` is built on the new `base64` plus the URL-safe replacements.
- **P18 (Task 5):** admin `typecheck` = `apps:build && types:check && tsc …`; the README notes `[build]` runs on `wrangler types`, dev and deploy.
- **P19 (Task 9):** the CLI dry-run summary uses `plural()`; `--api-url` is accepted by `csv dry-run` and `csv confirm` too.
- **P20 (Task 5, Task 10):** keep the not-found "Create link" button opening a form prefilled with the path as slug (a link needs a destination, so it cannot be a single click); ADR 0021 and the PR body list this as a deviation from the spec's "one-click".

## Review Focus

1. **Spreadsheet round trip.** Opened and saved in Excel or Google Sheets: BOM, CRLF, `TRUE`/`FALSE`, quoted multi-line titles and formula-guarded cells come back unchanged, and a reformatted date is a row error naming `expires_at`, never a silent change. Tests: Task 1 (round trip) and Task 3 (untouched export is all unchanged; Excel shape; `12/13/2026`).
1. **Hostile text in views.** Not-found paths and referrer hosts come from anonymous scanners, and titles and OpenGraph values from third-party pages: `<img src=x onerror=…>`, quotes and `&` must render as text, and a non-`data:` image URL must never become an `<img>`. Tests: Task 4 (`html` escaping), Task 5, Task 7, Task 8.
1. **Data changing under a plan.** A link edited after export (`stale`), edited after the dry run (`changed`), deleted after the dry run (`gone`), a slug taken by another writer before a create is confirmed (`slug_taken`), and a plan confirmed twice (`409 plan_applied`). Tests: Task 3.
1. **Slug case.** `Promo` and `promo` are different links in CSV creates, in a slug edit, in the claim set, and in the not-found create action. Tests: Task 3 and Task 5.
1. **Host variance.** A host that sends a `tool-result` with `isError`, a result of an unexpected shape, no `hostContext`, a `tool-cancelled`, or never answers a request: the view shows a message and never throws; a pending call ends as `timeout`. Tests: Task 4.

---

### Task 1: CSV codec and export

**Files:**
- Create: `packages/admin/src/csv/codec.ts`, `packages/admin/src/csv/columns.ts`, `packages/admin/src/csv/schemas.ts`, `packages/admin/src/csv/service.ts`, `packages/admin/src/mcp/tools/csv.ts`
- Modify: `packages/admin/src/api/bulk.ts`, `packages/admin/src/mcp/server.ts` (append `registerCsvTools` after `registerBulkTools`)
- Test: `packages/admin/test/csv-codec.test.ts`, `packages/admin/test/api-bulk-export.test.ts`, `packages/admin/test/mcp-csv.test.ts`, `packages/admin/test/helpers/mcp.ts` (`EXPECTED_TOOLS` + `csv_export`), `packages/admin/test/mcp-server.test.ts` (annotation `csv_export: RO`), `packages/admin/test/openapi-resources.test.ts` (`'/api/bulk/export': { get: 'bulkExport' }`, operations 29)

**Interfaces:**
- Produces (`codec.ts`): `class CsvSyntaxError extends Error`; `parseCsv(text: string): { header: string[]; records: Array<{ row: number; cells: string[] }> }` (blank records dropped, `row` per Decision 13, cells formula-unescaped); `serializeCsv(rows: ReadonlyArray<ReadonlyArray<string | null>>): string` (no BOM; CRLF after every record; quoting and formula guard per Decision 13; `null` → empty); `joinTags(tags: readonly string[]): string`; `splitTags(cell: string): string[]`; `export const BOM = '﻿'`.
- Produces (`columns.ts`): `export const CSV_COLUMNS` (the 24 names in Decision 14's order, `as const`); `export type CsvColumn = (typeof CSV_COLUMNS)[number]`; `export const READ_ONLY_COLUMNS: ReadonlySet<CsvColumn>` (`short_url`, `source`, `created_at`, `updated_at`); `cellOf(link: Link, column: CsvColumn): string | null` (export form: `status` as text, `og_passthrough` as `true`/`false`, `tags` via `joinTags`, `null` for null fields and for empty tags); `linkCells(link: Link): Array<string | null>`.
- Produces (`schemas.ts`): `CSV_EXPORT_MAX_LINKS = 1000`; `CsvExportQuery = z.object(LINK_FILTER_SHAPE).openapi('CsvExportQuery')`.
- Produces (`service.ts`): `exportCsv(ctx: ServiceContext, filter: LinkFilterInput): Promise<{ csv: string; rows: number }>`.
- Consumes: `linkFilterSql`, `LINK_COLUMNS`, `LINK_FROM`, `rowFromD1`, `toLink` (`src/links/read.ts`); `LINK_FILTER_SHAPE`, `LinkFilter` (`src/links/schemas.ts`).

- [ ] **Step 1: Write the failing codec tests** (`csv-codec.test.ts`)
  - `parseCsv('id,title\r\n1,"a, ""b"""\r\n')` → `header` `['id','title']`, `records` `[{ row: 2, cells: ['1','a, "b"'] }]`.
  - LF-only input, no final newline, a leading BOM and two trailing empty lines all parse to the same result.
  - `parseCsv('id,title\n1,"x\ny"\n2,z\n')` → rows `2` and `3`, first title `'x\ny'`.
  - `parseCsv('id,title\n,\n3,z\n')` → only `{ row: 3, cells: ['3','z'] }` (an all-empty record is dropped but counted).
  - Each throws `CsvSyntaxError` whose message names the row: an unterminated quote; `a"b` in an unquoted cell; text after a closing quote (`"a"b`); a bare CR outside quotes; `id,title\n1\n` → message `Row 2 has 1 field; the header has 2.`
  - `parseCsv("id\n'=SUM(1)\n''x\n")` → cells `=SUM(1)` and `'x`.
  - `serializeCsv([['a', null, 'b,c', 'q"r', 'x\ny', ' lead', '=1+1', '-abc', "'q", '@x']])` === `a,,"b,c","q""r","x\ny"," lead",'=1+1,'-abc,''q,'@x\r\n`.
  - Round trip: for every `s` of `['=cmd', "'", ',', '"', 'a\r\nb', 'é', '🔗', '+1', '@x', '\tlead', 'trail ', '']`, `parseCsv(serializeCsv([['h', 'k'], [s, 'k']])).records[0]?.cells[0]` equals `s` (the `''` case is a blank cell and the record is not blank because of `k`).
  - `joinTags(['a', 'b|c', 'd\\e'])` === `'a|b\\|c|d\\\\e'`; `splitTags` of it returns the input; `splitTags(' a | b ||')` → `['a','b']`; `splitTags('')` → `[]`.
- [ ] **Step 2: Run them** — `npm test -w packages/admin -- csv-codec` → FAIL (module not found).
- [ ] **Step 3: Implement `codec.ts`** as a single-pass state machine over the string (field start, unquoted, quoted, quote-in-quoted); `columns.ts` per the Interfaces.
- [ ] **Step 4: Write the failing export tests** (`api-bulk-export.test.ts`, through `callApi`/`exports.default.fetch`)
  - Two links on a fresh domain, one with `tags: ['b','a|x']`, `utm.source: 'news'`, `title: '=cmd'`, one with no optional fields: `GET /api/bulk/export?domain=<host>` → 200, `Content-Type` `text/csv; charset=utf-8`, `Content-Disposition` `attachment; filename="slingshot-links.csv"`, `Cache-Control` `no-store`; body starts with `﻿`; first line is the 24 column names joined by `,`; `parseCsv(body)` gives 2 records newest first; the first link's `tags` cell is `b|a\|x` (stored order), its `title` cell parses back to `=cmd` and appears in the raw body as `'=cmd`; empty fields are empty cells; `og_passthrough` is `false`; `updated_at` equals the API's `updatedAt`.
  - `?tag=b` returns only the tagged link; an unknown domain filter returns only the header line; another account's links never appear.
  - `seedLinks(accountId, host, 1001)` then export by domain → `400 too_many_links` with message `More than 1000 links match. Narrow the filter.`; exactly 1000 → 200 with 1000 records.
  - MCP `csv_export` with `{ domain }` → `structured.rows` 2, `structured.csv` equals the REST body, first text `Exported 2 links as CSV. Edit it, then send the whole text to csv_dry_run.`; `{ nope: 1 }` → `rpcError`.
- [ ] **Step 5: Implement** `exportCsv` (query `SELECT ${LINK_COLUMNS} ${LINK_FROM} WHERE … ORDER BY l.created_at DESC, l.id DESC LIMIT 1001`; `linkFilterSql` null → header only; `csv = BOM + serializeCsv([CSV_COLUMNS, ...links.map(linkCells)])`), the `bulkExport` route in `src/api/bulk.ts` (tag `bulk`, query `CsvExportQuery`, responses 200 `text/csv` with `schema: z.string()`, 400, 401; return `c.body(csv, 200, headers)`, or a plain `Response` if the route typing refuses it), and `registerCsvTools` with `csv_export` (input `z.strictObject(LINK_FILTER_SHAPE)`, `annotations: { readOnlyHint: true }`, description: `Exports the links a search filter matches (at most 1000) as CSV, one row per link with a stable id column. Edit values, add rows without an id for new links, then send the whole text to csv_dry_run. Tags are separated by |; short_url, source, created_at and updated_at are read-only.`).
- [ ] **Step 6: Run** `npm run typecheck -w packages/admin && npm run test:coverage -w packages/admin` → PASS, coverage 100.
- [ ] **Step 7: Commit**

```bash
git add packages/admin
git commit --no-gpg-sign -F - <<'EOF'
feat(admin): export links as CSV

- add an RFC 4180 codec with a round-tripping formula guard
- add GET /api/bulk/export and the csv_export tool

related #7

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
```

### Task 2: Bulk plans that create links

**Files:**
- Modify: `packages/admin/src/bulk/schemas.ts`, `packages/admin/src/bulk/service.ts`, `packages/admin/src/links/write.ts`
- Test: `packages/admin/test/bulk-plan-items.test.ts` (new), existing `api-bulk-*.test.ts` stay green unchanged

**Interfaces:**
- Produces (`bulk/schemas.ts`):

```ts
export type PlanCreateInput = Omit<CreateLinkInput, 'source' | 'shortioId' | 'createdAt' | 'variables'>;
export type UpdatePlanItem = { id: string; updatedAt: string; shortUrl: string; input: UpdateLinkInput; row?: number };
export type CreatePlanItem = { create: true; row: number; shortUrl: string | null; input: PlanCreateInput };
export type PlanItem = UpdatePlanItem | CreatePlanItem;
export type PlanOperation = BulkOperationInput | { kind: 'csv' };
```

  `BulkResultSchema`: `applied: { linkId: string; shortUrl: string; row?: number }[]`, `refused: { linkId: string | null; shortUrl: string | null; row?: number; code: string; message: string }[]` (`row: z.number().int().optional()`).
- Produces (`bulk/service.ts`): `planDigest(accountId: string, operation: PlanOperation, items: PlanItem[]): Promise<string>` (same formula); `storePlan(ctx: ServiceContext, operation: PlanOperation, filter: LinkFilterInput | Record<string, never>, items: PlanItem[]): Promise<{ planId: string; digest: string; expiresAt: string }>` (the prune-and-insert batch moved out of `dryRunBulk`, which now calls it).
- Produces (`links/write.ts`): `export interface CreateLinkOptions { batchId?: string }`; `createLink(ctx, request, options: CreateLinkOptions = {})` passes `batchId` to `changeLogStatement`.
- `applyBulk` loop: an item with `'create' in item` → `createLink(ctx, { ...item.input, source: 'created' }, { batchId: planId })`, applied `{ linkId: link.id, shortUrl: link.shortUrl, row }`; an `ApiFailure` → refused `{ linkId: null, shortUrl: item.shortUrl, row, code, message }` with the write's own code (no `changed`/`gone` mapping); update items as today, with `row` copied into the result row only when the item has one.

- [ ] **Step 1: Write the failing tests** (`bulk-plan-items.test.ts`, service-level with a `ServiceContext` built like `test/service.test.ts` does, items stored with `storePlan`, confirmed with `applyBulk`)
  - A create item (`openGraph: 'skip'`, `template: null`, slug `New-1`, tags `['x']`) applies: `GET /api/links/{id}` shows it; one `change_log` row with `action = 'create'` and `batch_id = planId`; the KV key `link:<host>:New-1` exists; result `applied` `[{ linkId, shortUrl: 'https://<host>/New-1', row: 2 }]`.
  - Slug taken between store and confirm (create `New-1` through the API first) → `refused` `[{ linkId: null, shortUrl: 'https://<host>/New-1', row: 2, code: 'slug_taken' }]`, and the next item still applies.
  - A random-slug create item (no `slug`, `shortUrl: null`) applies with a 7-character slug from `SLUG_ALPHABET`.
  - A create item with `openGraph: 'fetch'` and `mockFetch` serving `<meta property="og:title" content="Hi">` for the destination → the link's `og.title` is `Hi`.
  - Mixed order update, create, update → `applied` in plan order with rows 2, 3, 4.
  - `planDigest(accountId, { kind: 'csv' }, items)` equals the lowercase hex of `crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify({ v: 1, accountId, operation: { kind: 'csv' }, items })))`.
  - A filter plan's result rows have no `row` key (`'row' in result.applied[0]` is false).
  - `createLink` without options leaves `change_log.batch_id` NULL.
- [ ] **Step 2: Run** `npm test -w packages/admin -- bulk-plan-items` → FAIL.
- [ ] **Step 3: Implement** per the Interfaces. `items_json` holds the union as is (`JSON.stringify` drops undefined keys).
- [ ] **Step 4: Run** `npm run typecheck -w packages/admin && npm run test:coverage -w packages/admin` → PASS, coverage 100; the existing bulk tests pass unchanged.
- [ ] **Step 5: Commit** — title `feat(admin): let bulk plans create links`, bullets `- add create items to stored plans, applied through createLink`, `- record the plan id on created links' change_log rows`, footer `related #7`.

### Task 3: CSV dry run and confirm

**Files:**
- Create: `packages/admin/src/csv/diff.ts`
- Modify: `packages/admin/src/csv/columns.ts` (add `parseCell`), `packages/admin/src/csv/schemas.ts`, `packages/admin/src/csv/service.ts`, `packages/admin/src/api/bulk.ts`, `packages/admin/src/mcp/tools/csv.ts`, `packages/admin/src/mcp/tools/bulk.ts` (`bulk_confirm` description), `packages/admin/src/mcp/server.ts` (`SERVER_INSTRUCTIONS` append: ` To edit many links in a spreadsheet, call csv_export, edit the CSV, call csv_dry_run with the whole text, show the result, then call bulk_confirm.`)
- Test: `packages/admin/test/csv-diff.test.ts`, `packages/admin/test/api-bulk-csv.test.ts`, `packages/admin/test/mcp-csv.test.ts`, helpers/annotations/openapi updates (`'/api/bulk/csv/dry-run': { post: 'bulkCsvDryRun' }`, operations 30, schema names `CsvPlan`)

**Interfaces:**
- Produces (`schemas.ts`): `CSV_MAX_CHARS = 2097152`, `CSV_MAX_ROWS = 1000`, `CSV_MAX_FETCHES = 25`; `CsvDryRunBody = z.strictObject({ csv: z.string().min(1).max(CSV_MAX_CHARS) }).openapi('CsvDryRunBody')`; `CsvPlanSchema` (`.openapi('CsvPlan')`):

```ts
{ planId: uuid; digest: string; expiresAt: string; operation: { kind: 'csv' };
  rows: int /* data records read */; unchanged: int;
  changes: Array<{ row: int; linkId: string; shortUrl: string; field: string; before: string | null; after: string | null }>;
  creates: Array<{ row: int; shortUrl: string | null; fields: Array<{ field: string; value: string }> }>;
  errors: Array<{ row: int; linkId: string | null; column: string | null; code: string; message: string }> }
```

- Produces (`columns.ts`): `parseCell(column: CsvColumn, text: string): { ok: true; value: unknown } | { ok: false; message: string }` using the REST schemas (`HttpUrl`, `IsoDateTime`, `TagList` over `splitTags`, `RedirectStatusSchema` over `Number(text)` for `/^\d{3}$/`, `parseHostnameInput`, `isValidSlug`, title 1–500, UTM 1–200, override limits from `OgOverridesPatch`, `true`/`false` case-insensitive), empty text → `null` for nullable columns, `[]` for `tags`, and `{ ok: false, message: 'must not be empty' }` for `domain`, `slug`, `destination`, `status`, `og_passthrough`.
- Produces (`diff.ts`, pure): `diffLink(link: Link, cells: ReadonlyMap<CsvColumn, string>): { kind: 'unchanged' } | { kind: 'errors'; errors: Array<{ column: CsvColumn; code: 'invalid_value' | 'missing_value'; message: string }> } | { kind: 'change'; input: UpdateLinkInput; fields: Array<{ field: CsvColumn; before: string | null; after: string | null }> }` — compares parsed values with the link's (URLs as `href`, dates as ISO, tags as sorted sets, everything else exactly, slug case-sensitive); `before` is `cellOf(link, column)` and `after` the same export form of the parsed value; read-only columns are skipped; `utm` and `ogOverrides` hold only the changed keys. `createInputOf(cells): { ok: true; input: PlanCreateInput; fields: Array<{ field: CsvColumn; value: string }> } | { ok: false; errors: … }` — requires `domain` and `destination` (absent or empty → `missing_value`), `slug` optional (empty → omitted, random at confirm), sets `template: null`, `openGraph: 'fetch'`; `fields` lists the non-empty editable cells in column order.
- Produces (`service.ts`): `dryRunCsv(ctx: ServiceContext, body: { csv: string }): Promise<CsvPlan>`.
- Consumes: Task 1's codec and columns; Task 2's `storePlan`, `PlanItem`; `findAccountDomain`, `slugTaken`, `checkNoLoop`, `checkSchedule`, `shortUrlOf`.

`dryRunCsv` order (each refusal before step 5 stores nothing):
1. `parseCsv`; a `CsvSyntaxError` → `400 invalid_csv` with its message. Header: no `id` → `400 invalid_csv` `The CSV needs an id column.`; an unknown name → `Unknown column "<name>".`; a repeat → `Column "<name>" appears twice.` More than 1000 records → `400 too_many_rows` `The CSV has more than 1000 rows. Split it.`
1. Per record: empty `id` → create; `id` not a UUID → row error `invalid_value` (`column: 'id'`); a repeated `id` → `duplicate_id` on the later rows.
1. One query loads the account's links for all ids (`l.id IN (SELECT value FROM json_each(?))`); a missing id → `not_found` (`The link is not in this account.`). For each found link: a non-empty `updated_at` cell that differs → `stale` (`column: 'updated_at'`, `The link changed after the export. Export it again.`); else `diffLink`. Creates → `createInputOf`.
1. Count: changes + creates > 100 → `400 too_many_changes` `More than 100 rows change or create a link. Split the CSV.`; creates + changes whose input has `destination` > 25 → `400 too_many_fetches` `More than 25 rows create a link or change a destination, and each one fetches OpenGraph data. Split the CSV.`
1. Per candidate, in row order: resolve the target domain (cache per hostname; missing → `unknown_domain`); a new slug position (create with a slug, or an update changing domain or slug) is refused `slug_taken` when `slugTaken(ctx, domainId, slug, excludeId)` or the claim set has `${domainId}\n${slug}`, else claimed; `checkNoLoop` on the final destination and expired destination (skipped for a random-slug create); `checkSchedule` on the merged `starts_at`/`expires_at`/`expired_destination`. A refusal becomes a row error with its `ApiFailure` code and message, and its claim is not added.
1. `storePlan(ctx, { kind: 'csv' }, {}, items)` and return the plan; `changes` are the per-field rows of every update item.

- [ ] **Step 1: Write the failing pure tests** (`csv-diff.test.ts`): `diffLink` unchanged for `linkCells` of the same link; title edit → one field `title` `Old` → `New` and input `{ title: 'New' }`; empty `title` → `after: null`, input `{ title: null }`; `tags` `b|a` vs stored `['a','b']` → unchanged; destination `https://www.example.com` vs stored `https://www.example.com/` → unchanged; slug `Promo` vs `promo` → a change; `og_passthrough` `TRUE` vs `false` → change to `true`; `expires_at` `12/13/2026` → errors `[{ column: 'expires_at', code: 'invalid_value' }]`; `status` `303` → `invalid_value`; empty `destination` → `missing_value`; an edited `short_url` cell → unchanged; `utm_source` only → input `{ utm: { source: 'x' } }`. `createInputOf` without `domain` → `missing_value` for `domain`; with an empty slug → no `slug` key, `template: null`, `openGraph: 'fetch'`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** `parseCell`, `diff.ts`.
- [ ] **Step 4: Write the failing service tests** (`api-bulk-csv.test.ts`, REST end to end; destinations served by `mockFetch` where a fetch happens)
  - Export then dry-run the untouched export → `changes []`, `creates []`, `errors []`, `unchanged` = link count, `rows` = link count; also after round-tripping through `serializeCsv(parseCsv(...))` with CRLF replaced by LF.
  - Title edit on row 2 → `changes` `[{ row: 2, linkId, shortUrl, field: 'title', before: 'Old', after: 'New' }]`; nothing written before confirm (the link, the `link` and `change_log` row counts and the KV value are unchanged); `POST /api/bulk/{planId}/apply` with the digest → `applied` `[{ linkId, shortUrl, row: 2 }]`, the link has the new title, its `change_log` row has `batch_id = planId`, KV updated.
  - Create rows `Promo` and `promo` on one domain → two `creates` with `shortUrl` `https://<host>/Promo` and `https://<host>/promo`; confirm creates both. Two creates of `dup` → the second row is `slug_taken`. An empty slug → `shortUrl: null`; confirm creates a random slug.
  - Stale: export, `PATCH` the link, dry-run the old export → row error `stale` with `column: 'updated_at'`, nothing in the plan for it.
  - Changed after the dry run: dry run, `PATCH`, confirm → `refused` `changed` with its row; deleted after the dry run → `gone`; a create whose slug another writer takes before confirm → `refused` `slug_taken` with `linkId: null`; a second confirm → `409 plan_applied`.
  - Another account's link id → `not_found`; a repeated id → `duplicate_id`; `id` `abc` → `invalid_value`.
  - Destination set to the link's own short URL → `destination_loops`; `expires_at` before `starts_at` → `invalid_schedule`; unknown create domain → `unknown_domain`; create without `destination` column → `missing_value`.
  - Excel shape: BOM, CRLF, `og_passthrough` `TRUE`, a quoted multi-line title, `'=cmd` title → parses, title change to `=cmd` exactly.
  - A CSV with only `id,title` edits titles and changes nothing else.
  - Header errors → `400 invalid_csv` for no `id`, `foo` (message contains `"foo"`), a repeated `title`; a syntax error → `400 invalid_csv` naming the row. 1001 records (generated text with fresh UUIDs) → `400 too_many_rows`; 101 seeded links all retitled → `400 too_many_changes`; 26 creates → `400 too_many_fetches`; `csv: ''` → `400 invalid_request`.
  - MCP `csv_dry_run` → same plan shape; first text `Dry run: 1 change on 1 link, 0 new links, 0 errors, 3 unchanged among 4 rows. Nothing was written. To apply, call bulk_confirm with planId <id> and digest <digest> before <expiresAt>.`; `bulk_confirm` applies it.
- [ ] **Step 5: Implement** `dryRunCsv`, the `bulkCsvDryRun` route (`POST /bulk/csv/dry-run`, tag `bulk`, body `CsvDryRunBody`, 200 `CsvPlanSchema`, 400 listing `invalid_csv`, `too_many_rows`, `too_many_changes`, `too_many_fetches`, 401), the `csv_dry_run` tool (input `CsvDryRunBody`, `readOnlyHint: true`, description: `Validates an edited CSV from csv_export (at most 1000 rows) and plans its changes: changed fields per link, new links (rows without an id), and refused rows with their reasons. Nothing is written: confirm with bulk_confirm, the planId and the digest within 15 minutes. A link changed after the export or after this dry run is refused.`), and the `bulk_confirm` description (`Applies a bulk_dry_run or csv_dry_run plan, …` keeping the rest).
- [ ] **Step 6: Run** `npm run typecheck -w packages/admin && npm run test:coverage -w packages/admin` → PASS, 100.
- [ ] **Step 7: Commit** — title `feat(admin): dry-run and apply a CSV of links`, bullets `- validate every row and store the diff as a bulk plan`, `- refuse rows changed since the export or the dry run`, `- add POST /api/bulk/csv/dry-run and the csv_dry_run tool`, footer `related #7`.

### Task 4: MCP Apps view bridge and test project

**Files:**
- Create: `packages/admin/apps/shared/bridge.ts`, `html.ts`, `narrow.ts`, `mount.ts`, `style.css`; `packages/admin/apps/test/helpers/fake-bridge.ts`; tests `packages/admin/apps/test/{bridge,bridge-conformance,html,narrow,mount}.test.ts`; `packages/admin/vitest.apps.config.mts`; `packages/admin/tsconfig.apps.json`
- Modify: `packages/admin/package.json` (devDependencies `"@modelcontextprotocol/ext-apps": "2.0.4"`, `"happy-dom": "^21.0.4"`; scripts `"typecheck": "npm run types:check && tsc --noEmit && tsc --noEmit -p tsconfig.node.json && tsc --noEmit -p tsconfig.apps.json"`, `"test": "vitest run && vitest run -c vitest.apps.config.mts"`, `"test:coverage": "vitest run --coverage && vitest run --coverage -c vitest.apps.config.mts"`), `packages/admin/tsconfig.node.json` (include `vitest.apps.config.mts`), `package-lock.json`

**Interfaces:**
- `tsconfig.apps.json`: extends `../../tsconfig.base.json`, `lib: ["es2023", "dom", "dom.iterable"]`, `types: []`, include `apps/**/*.ts`. `vitest.apps.config.mts`: `environment: 'happy-dom'`, `restoreMocks: true`, include `apps/test/**/*.test.ts`, coverage istanbul over `apps/**/*.ts` excluding `apps/test/**`, `reportsDirectory: '.build/coverage/apps'`, reporters `text-summary`, `lcov`, thresholds 100.
- Produces (`bridge.ts`):

```ts
export const PROTOCOL_VERSION = '2026-01-26';
export const REQUEST_TIMEOUT_MS = 60000;
export interface BridgeIo { post(message: unknown): void; subscribe(listener: (data: unknown) => void): () => void }
export function windowIo(win: Window): BridgeIo; // post: win.parent.postMessage(m, '*'); only events whose source is win.parent
export type ToolOutcome = { ok: true; data: Record<string, unknown> } | { ok: false; code: string; message: string };
export function toolOutcomeOf(result: unknown): ToolOutcome;
export interface HostContext { theme?: 'light' | 'dark'; variables?: Record<string, string> }
export interface Bridge {
  connect(): Promise<HostContext>;
  callTool(name: string, args: Record<string, unknown>): Promise<ToolOutcome>; // never rejects
  notifySize(height: number): void;
  onToolInput(cb: (args: Record<string, unknown>) => void): void;
  onToolResult(cb: (outcome: ToolOutcome) => void): void;
  onHostContext(cb: (ctx: HostContext) => void): void;
  onTeardown(cb: () => void): void;
}
export function createBridge(io: BridgeIo, appName: string): Bridge;
```

  Wire rules: requests are `{ jsonrpc: '2.0', id: n, method, params }` with ids 1, 2, …; `connect` sends `ui/initialize` `{ protocolVersion: PROTOCOL_VERSION, appInfo: { name: appName, version: '1' }, appCapabilities: { availableDisplayModes: ['inline'] } }`, then on the result sends the notification `ui/notifications/initialized` `{}` and resolves the narrowed `result.hostContext` (`theme` only `light`/`dark`; `variables` only `--*` keys with string values from `styles.variables`); an error or timeout rejects. `callTool` sends `tools/call` `{ name, arguments }`; a JSON-RPC error → `{ ok: false, code: 'rpc_error', message }`; no answer in `REQUEST_TIMEOUT_MS` → `{ ok: false, code: 'timeout', message: 'The host did not answer.' }`. `notifySize` sends `ui/notifications/size-changed` `{ height }`. Incoming: a response settles its pending request; host request `ping` → result `{}`; `ui/resource-teardown` → run teardown callbacks, result `{}`; any other host request → error `{ code: -32601, message: 'Method not found' }`; notifications `ui/notifications/tool-input` (`params.arguments` object), `ui/notifications/tool-result` (`toolOutcomeOf(params)`), `ui/notifications/tool-cancelled` (`{ ok: false, code: 'cancelled', message: 'The tool call was cancelled.' }` to the result callbacks), `ui/notifications/host-context-changed` (narrowed); anything that is not a `jsonrpc: '2.0'` object is ignored. `toolOutcomeOf`: not an object → `{ ok: false, code: 'bad_result', message: 'The tool returned an unexpected result.' }`; `isError: true` → `structuredContent.error.{code,message}` when both are strings, else the first text content as `{ code: 'tool_error', message }`; otherwise `{ ok: true, data }` with `structuredContent` when it is a non-array object, else `{}`.
- Produces (`html.ts`): `interface Html { readonly __html: string }`; `html(strings, ...values): Html` (strings and numbers escaped, `Html` inserted as is, arrays of `Html` joined, `null`/`undefined`/`false` → empty); `escapeHtml(text: string): string` (`&`, `<`, `>`, `"`, `'`); `isImageDataUrl(url: string): boolean` (`/^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+=*$/`).
- Produces (`narrow.ts`): `isObj`, `str(o, k): string | null`, `num(o, k): number | null`, `strOrNull(o, k): string | null | undefined` (undefined = wrong type), `arr(o, k): unknown[] | null`.
- Produces (`mount.ts`):

```ts
export interface ActionContext<S> { state: S; element: HTMLElement; form: Record<string, string>; bridge: Bridge; set(next: S): void }
export interface ViewSpec<S> {
  initial: S;
  render(state: S): Html;
  toolResult(state: S, outcome: ToolOutcome): S;
  toolInput?(state: S, args: Record<string, unknown>): S;
  afterToolResult?(ctx: ActionContext<S>): void | Promise<void>;
  actions: Record<string, (ctx: ActionContext<S>) => void | Promise<void>>;
}
export function applyHostContext(doc: Document, ctx: HostContext): void; // data-theme on <html>, CSS variables on its style
export function mountView<S>(doc: Document, bridge: Bridge, spec: ViewSpec<S>): { state(): S };
```

  `mountView` renders into `#app`, registers the bridge callbacks before `connect()`, applies the host context (and later changes), and on a failed connect renders `<p class="error">Could not connect to the host.</p>`. Clicks on `[data-action]` elements that are not submit buttons and `submit` events of `form[data-action]` (default prevented) run the named action; `form` holds the closest form's values (`FormData`, plus each checkbox as `'true'`/`'false'`). An action that throws leaves the state and renders `<p class="error">Something went wrong.</p>` above the view. After each render it calls `notifySize(Math.ceil(doc.documentElement.getBoundingClientRect().height))` when the height changed.
- `style.css`: plain CSS over the spec's host variables with fallbacks (`var(--color-text-primary, #1a1a1a)` and the like), a dark fallback under `[data-theme="dark"]`, and the classes the views use (`error`, `muted`, `card`, `diff-before`, `diff-after`, `bar-edge`, `bar-shortio`, `cutover`).

- [ ] **Step 1: Write the failing tests**
  - `bridge.test.ts` (in-memory `BridgeIo` pair, fake timers), one test per wire rule above: the exact `ui/initialize` params; `connect` resolving `{ theme: 'dark', variables: { '--color-text-primary': '#fff' } }` with a non-`--` key and a non-string value dropped; `initialized` sent after the result; a JSON-RPC error rejecting `connect`; each `callTool` outcome (result, structured `isError`, text-only `isError`, JSON-RPC error, 60 s `timeout`); `ping`, teardown (callbacks first) and an unknown host request; each notification; ignored non-objects, `jsonrpc: '1.0'` and unknown response ids; `windowIo` source filter and `'*'` target.
  - `bridge-conformance.test.ts`: `new AppBridge(null, { name: 'test-host', version: '0' }, { serverTools: {} }, { hostContext: { theme: 'dark' } })` from `@modelcontextprotocol/ext-apps/app-bridge`, connected to our bridge through a `Transport` object (`start`, `send` → our io listeners, `close`; our `post` → `transport.onmessage`): `connect()` resolves `theme: 'dark'`; the host's `oninitialized` fires; `sendToolInput({ arguments: { a: 1 } })` and `sendToolResult({ content: [], structuredContent: { x: 1 } })` reach our callbacks as `{ a: 1 }` and `{ ok: true, data: { x: 1 } }`; our `callTool('get_stats', { tag: 't' })` reaches `oncalltool` with that name and arguments and returns its result; `notifySize(300)` reaches `onsizechange` with `height: 300`; `teardownResource({ reason: 'done' })` resolves after our teardown callback ran.
  - `html.test.ts`: ``html`<p>${'<img src=x onerror=alert(1)>'}</p>`.__html`` === `<p>&lt;img src=x onerror=alert(1)&gt;</p>`; quotes and `&` escaped; nested `Html` and arrays not double-escaped; `null`/`false` empty; `isImageDataUrl` true for a PNG data URL and false for `https://…`, `data:image/svg+xml;base64,…` and `javascript:…`.
  - `mount.test.ts` (happy-dom, `fake-bridge.ts` exposing `emitResult`, `emitInput`, `emitContext`, a `connect` that resolves or rejects, and `callTool` as `vi.fn`): initial render; a tool result re-renders; a click action and a form-submit action run with the form values (checkbox `false` when unchecked); an unknown action does nothing; a throwing action shows `Something went wrong.`; a rejected connect shows `Could not connect to the host.`; host context sets `data-theme` and a CSS variable; `notifySize` is called once per height change (stub `getBoundingClientRect`); `afterToolResult` runs after each result.
  - `narrow.test.ts`: each helper on matching, missing and wrong-typed keys.
- [ ] **Step 2: Run** `npx vitest run -c vitest.apps.config.mts` (in `packages/admin`) → FAIL.
- [ ] **Step 3: Implement** the shared modules per the Interfaces.
- [ ] **Step 4: Run** `npm run typecheck -w packages/admin && npm run test:coverage -w packages/admin` → PASS; both coverage summaries 100.
- [ ] **Step 5: Commit** — title `feat(admin): add the MCP Apps view bridge`, bullets `- speak the MCP Apps postMessage protocol in a small typed bridge`, `- check it against the official AppBridge in a conformance test`, `- add the happy-dom test project for browser views`, footer `related #7`.

### Task 5: Serve the views, and the not-found report app

**Files:**
- Create: `packages/admin/build-apps.mts`, `packages/admin/src/mcp/apps/views.ts`, `packages/admin/apps/not-found/{main,model,view}.ts`; tests `packages/admin/apps/test/build.test.ts`, `packages/admin/apps/test/not-found.test.ts`, `packages/admin/test/mcp-apps.test.ts`
- Modify: `packages/admin/package.json` (`"apps:build": "node build-apps.mts"`; prefix `npm run apps:build && ` to `test` and `test:coverage`, and insert it after `types:check` in `typecheck`; devDependency `"esbuild": "^0.28.2"`), `packages/admin/wrangler.toml`, `packages/admin/vitest.config.mts` (coverage `exclude: ['src/**/*.gen.ts']`), `packages/admin/tsconfig.node.json` (include `build-apps.mts`), `.gitignore` (`*.gen.ts`), `packages/admin/src/mcp/server.ts` (append `registerAppResources` last), `packages/admin/src/mcp/tools/reports.ts` (`not_found_report` gets `_meta: appToolMeta('not-found')`), `package-lock.json`

**Interfaces:**
- Produces (`build-apps.mts`): `export async function buildViews(opts: { appsDir: string; outFile: string }): Promise<string[]>` — views are the directories of `appsDir` (except `shared` and `test`) that contain `main.ts`, named `^[a-z][a-z0-9-]*$`, sorted; esbuild `{ entryPoints: [main.ts], bundle: true, format: 'iife', platform: 'browser', target: 'es2022', minify: true, write: false, legalComments: 'none', charset: 'utf8', logLevel: 'warning' }`; throws when the script contains `</script` or `<!--` (case-insensitive) or the CSS contains `</style`; document exactly `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Slingshot</title><style>${css}</style></head><body><main id="app" aria-live="polite"></main><script>${js}</script></body></html>`; writes `// Generated by build-apps.mts from apps/. Do not edit.\nexport const VIEW_HTML: Readonly<Record<string, string>> = ${JSON.stringify(map, null, 2)};\n` only when the content changed. Entry: `if (import.meta.main) await buildViews({ appsDir: join(import.meta.dirname, 'apps'), outFile: join(import.meta.dirname, 'src/mcp/apps/views.gen.ts') })`.
- `wrangler.toml` (with a comment saying the generated module is gitignored and wrangler runs this before deploy and dev):

```toml
[build]
command = "npm run apps:build"
watch_dir = "apps"
```

- Produces (`views.ts`):

```ts
export const RESOURCE_MIME_TYPE = 'text/html;profile=mcp-app';
export const RESOURCE_URI_META_KEY = 'ui/resourceUri';
export type ViewName = 'not-found'; // Tasks 6–8 add 'stats', 'bulk-diff', 'link-editor'
export const VIEWS: Readonly<Record<ViewName, { title: string; description: string }>>;
export function viewUri(view: ViewName): string; // `ui://slingshot/${view}.html`
export function appToolMeta(view: ViewName, visibility?: ReadonlyArray<'model' | 'app'>): Record<string, unknown>;
// { ui: { resourceUri, ...(visibility && { visibility: [...visibility] }) }, [RESOURCE_URI_META_KEY]: resourceUri }
export function viewHtml(view: ViewName, table: Readonly<Record<string, string>> = VIEW_HTML): string; // throws Error(`The ${view} view was not built. Run npm run apps:build.`)
export const registerAppResources: ToolRegistrar;
```

  `registerAppResources` registers each view: `server.registerResource(`slingshot-${view}`, viewUri(view), { title, description, mimeType: RESOURCE_MIME_TYPE, _meta: { ui: { prefersBorder: true } } }, async (uri) => ({ contents: [{ uri: uri.href, mimeType: RESOURCE_MIME_TYPE, text: viewHtml(view), _meta: { ui: { prefersBorder: true } } }] }))`. `VIEWS['not-found']`: title `Not-found report`, description `Paths that answered not found, with a button to create a link for a path.`
- Not-found app: `model.ts` `parseReport(data: Record<string, unknown>): { from: string; to: string; paths: Row[] } | null` (`Row = { domain, path, hits, lastSeen, lastReferrerHost }`, a malformed row drops the report to `null`); state `{ status: 'waiting' | 'ready' | 'error'; report; error: string | null; creating: { key: string; error: string | null } | null; created: Record<string, string> }` with `key = domain + '\n' + path`. `view.ts`: heading `Not-found paths, <from> to <to>`; empty → `No not-found paths from <from> to <to>.`; table columns Domain, Path, Hits, Last seen, Referrer, and an action cell: `isValidSlug(path)` (from `@andrewconnell/slingshot-core/slug`) → button `Create link` (`data-action="start"`, `data-key`); for the open key a `form data-action="create"` with `<input name="destination" type="url" required>`, Save and Cancel (`data-action="cancel"`) and its error; once created `Created <shortUrl>`; otherwise `Not a valid slug` (muted). `create` calls `create_link` with `{ domain, slug: path, destination }` exactly.

- [ ] **Step 1: Write the failing tests**
  - `apps/test/build.test.ts` (first line `// @vitest-environment node`): builds into a temp dir; returns `['not-found']`; the module's `VIEW_HTML['not-found']` starts with `<!doctype html>`, has one `<script>`, one `<style>`, no `/(src|href)\s*=\s*["']?https?:/i`; a second build leaves the file's mtime unchanged; a temp view whose source holds the string `'</script>'` either is refused or (if esbuild escapes it) yields a document whose only `</script` is the closing tag; assert whichever holds and say which in a comment.
  - `apps/test/not-found.test.ts`: a result renders rows; a path `<img src=x onerror=alert(1)>` renders as text (`root.querySelector('img') === null`) with `Not a valid slug`; path `Promo` on `aconn.me` → Save sends `create_link` `{ domain: 'aconn.me', slug: 'Promo', destination: 'https://www.example.com/x' }`; success shows `Created https://aconn.me/Promo`; an error outcome shows `slug_taken` message in the form; Cancel closes the form; `bad_result` or malformed data shows `The tool returned an unexpected result.`; an empty report shows the empty line.
  - `test/mcp-apps.test.ts` (Workers pool): `resources/list` includes `ui://slingshot/not-found.html` with `mimeType` `text/html;profile=mcp-app` and `_meta.ui.prefersBorder: true`; `resources/read` returns one content with the same URI, MIME type, `_meta`, and text starting `<!doctype html>`; `tools/list` → `not_found_report._meta.ui.resourceUri` and `._meta['ui/resourceUri']` both equal the URI; `appToolMeta('not-found', ['app']).ui.visibility` is `['app']`; `viewHtml('not-found', {})` throws; `RESOURCE_MIME_TYPE` and `RESOURCE_URI_META_KEY` equal the same-named exports of `@modelcontextprotocol/ext-apps/server`.
- [ ] **Step 2: Run** `npm test -w packages/admin` → FAIL.
- [ ] **Step 3: Implement** the build script, the scripts and config changes, `views.ts`, the registrar, the `_meta`, and the not-found app.
- [ ] **Step 4: Run** `npm run typecheck -w packages/admin && npm run test:coverage -w packages/admin && npm run test:scripts` → PASS, 100. `git status` shows no `views.gen.ts`.
- [ ] **Step 5: Commit** — title `feat(admin): serve MCP App views and not-found app`, bullets `- bundle apps/ views into a generated module at build time`, `- serve each view as a ui:// resource linked from its tools`, `- add the not-found report with a create-link action`, footer `related #7`.

### Task 6: Stats chart marking the short.io cutover

**Files:**
- Create: `packages/admin/apps/stats/{main,model,chart,view}.ts`; test `packages/admin/apps/test/stats.test.ts`
- Modify: `packages/admin/src/stats/schemas.ts` (`cutovers`), `packages/admin/src/stats/service.ts`, `packages/admin/src/mcp/tools/stats.ts` (`get_stats` `_meta: appToolMeta('stats')`, summary), `packages/admin/src/mcp/apps/views.ts` (`'stats'`: title `Click statistics`, description `Clicks per day with the short.io cutover marked, and top countries, referrers, browsers, systems and devices.`)
- Test: `packages/admin/test/api-stats.test.ts`, `packages/admin/test/mcp-apps.test.ts`

**Interfaces:**
- `StatsSchema` gains `cutovers: z.array(z.object({ domain: z.string(), date: Day }))`. `getStats` adds one statement to its batch:

```sql
SELECT d.hostname AS domain, MIN(CASE WHEN c.source = 'edge' THEN c.date END) AS date
  FROM click_daily c JOIN link l ON l.id = c.link_id JOIN domain d ON d.id = l.domain_id
 WHERE c.link_id IN (${linkSet}) AND c.clicks > 0
 GROUP BY d.id
HAVING MAX(c.source = 'shortio') = 1 AND date IS NOT NULL
 ORDER BY date, domain
```

- `get_stats` summary appends `` Cutover from short.io: <domain> on <date>.`` per entry (joined by a space) when the list is not empty.
- Produces (`chart.ts`): `type Bucket = { start: string; end: string; edge: number; shortio: number }`; `bucketDays(daily: Array<{ date: string; edge: number; shortio: number }>, from: string, to: string, maxBars = 180): Bucket[]`; `cutoverMarks(buckets: Bucket[], cutovers: Array<{ domain: string; date: string }>): Array<{ index: number; domain: string; date: string }>` (only dates inside `[buckets[0].start, last.end]`); `renderChart(buckets, marks, width = 640, height = 200): Html` — an `<svg role="img" aria-label="Clicks per day from <from> to <to>">` with one `<g>` per bucket holding a `rect.bar-shortio` under a `rect.bar-edge` and a `<title>` `<start> to <end>: <edge> edge, <shortio> short.io`, y scaled to the largest bucket total (at least 1), and per mark a `line.cutover` at the bucket's centre with a `<text>` `short.io → Slingshot, <domain>, <date>`.
- `model.ts`: `parseStats(data): StatsData | null` (subject, from, to, totals, daily, cutovers, breakdowns, importedBreakdowns); `subjectArgs(subject): Record<string, string>` (`{ link: id }`, `{ tag: name }` or `{ domain: hostname }`). View: subject heading (short URL, `Tag <name>` or the hostname), totals line `<clicks> clicks (edge <e>, short.io <s>)`, a `form data-action="range"` with `from`/`to` `type="date"` inputs, the chart, a legend, and one table per non-empty dimension for `breakdowns` and for `importedBreakdowns` (heading `Imported from short.io (whole period)`). `range` calls `get_stats` with `{ ...subjectArgs, from, to }`.

- [ ] **Step 1: Write the failing tests**
  - `api-stats.test.ts`: link with `shortio` rows `2027-01-01`…`2027-01-10` and `edge` rows from `2027-01-08` → `cutovers` `[{ domain: <host>, date: '2027-01-08' }]` (also when the range excludes it); only `edge` rows → `[]`; only `shortio` → `[]`; an `edge` row with 0 clicks before the first real one is ignored; domain scope where link A has only `shortio` and link B only `edge` → listed with B's first day; tag scope over two domains → two entries ordered by date; MCP `get_stats` summary ends with `Cutover from short.io: <host> on 2027-01-08.`; `tools/list` `get_stats._meta.ui.resourceUri` is `ui://slingshot/stats.html`.
  - `apps/test/stats.test.ts`: `bucketDays` over 30 days → 30 buckets, a missing day is zeros; over 3660 days → 175 buckets of 21 days (last shorter), sums preserved; `cutoverMarks` index for a date in bucket 3, none for a date outside; `renderChart` has one `line.cutover` per mark and escapes a domain `<b>`; a tool result renders the chart and tables; submitting the range calls `get_stats` with `{ link: '<id>', from: '2027-01-01', to: '2027-01-31' }` and renders the new result; an error outcome shows its message and keeps the old chart.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** `npm run typecheck -w packages/admin && npm run test:coverage -w packages/admin` → PASS, 100.
- [ ] **Step 5: Commit** — title `feat(admin): chart stats with the cutover date`, bullets `- derive each domain's short.io cutover from its first edge day`, `- add the stats chart app, opened by get_stats`, footer `related #7`.

### Task 7: Bulk diff app

**Files:**
- Create: `packages/admin/apps/bulk-diff/{main,model,view}.ts`; test `packages/admin/apps/test/bulk-diff.test.ts`
- Modify: `packages/admin/src/mcp/tools/bulk.ts` and `csv.ts` (`_meta: appToolMeta('bulk-diff')` on `bulk_dry_run`, `csv_dry_run`, `bulk_confirm`), `packages/admin/src/mcp/apps/views.ts` (`'bulk-diff'`: title `Bulk change`, description `Every change, new link and refused row of a dry run, with a Confirm button. Nothing is written before Confirm.`)
- Test: `packages/admin/test/mcp-apps.test.ts` (the three tools' `_meta`)

**Interfaces:**
- `model.ts`: `parsePlan(data): Plan | null` accepting both `BulkPlan` (operation kinds `addTag`, `removeTag`, `moveDomain`, `setExpiry`) and `CsvPlan` (`operation.kind === 'csv'`), normalized to `{ planId; digest; expiresAt; kind: 'filter' | 'csv'; changes: Array<{ row: number | null; linkId; shortUrl; field; before: string | null; after: string | null }>; creates: Array<{ row; shortUrl: string | null; fields }>; errors: Array<{ row: number | null; shortUrl: string | null; column: string | null; code; message }>; unchanged: number }` (array `before`/`after` joined with `, `); `parseResult(data): Result | null` for `BulkResult`. State `{ status: 'waiting' | 'plan' | 'confirming' | 'done' | 'error'; plan; result; error }`.
- `view.ts`: summary line; changes grouped by link (one heading row per short URL, then `field: before → after` with `diff-before`/`diff-after`), a New links table (row, short URL or `random slug`, fields), an Errors table; under them `Nothing has been written. The plan expires at <expiresAt>.` and, only when `status === 'plan'` and there is at least one change or create, a button `Confirm <n> changes` (`data-action="confirm"`); `done` shows `Applied <a>, refused <r>.` and the refused rows; `confirming` shows `Applying…` and no button.
- `confirm` calls `bulk_confirm` with exactly `{ planId, digest }`; an error with code `plan_applied`, `plan_expired` or `not_found` → status `error` (no button); any other error → back to `plan` with the message. A `bulk_confirm` tool result (opened by the model) → `done`.

- [ ] **Step 1: Write the failing tests** (`bulk-diff.test.ts`): rendering a plan makes no `callTool` call; a filter plan with tags arrays renders `a, b → a, b, c`; a CSV plan renders row numbers, a random-slug create and errors with columns; a plan with only errors has no Confirm button; one click calls `bulk_confirm` once with `{ planId, digest }` and the button disappears while it runs; the result shows applied and refused rows; `plan_expired` shows its message and no button; `rpc_error` restores the button; a `bulk_confirm` result alone renders `done`; hostile `shortUrl` and values are escaped. `mcp-apps.test.ts`: the three tools link `ui://slingshot/bulk-diff.html`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** `npm run typecheck -w packages/admin && npm run test:coverage -w packages/admin` → PASS, 100.
- [ ] **Step 5: Commit** — title `feat(admin): add the bulk diff app`, bullets `- show every change, new link and refusal of a dry run`, `- confirm through bulk_confirm only on the Confirm click`, footer `related #7`.

### Task 8: Link editor with OpenGraph preview

**Files:**
- Create: `packages/admin/src/og/schemas.ts`, `packages/admin/src/og/preview.ts`, `packages/admin/src/api/og.ts`, `packages/admin/src/mcp/tools/editor.ts`, `packages/admin/apps/link-editor/{main,model,view}.ts`; tests `packages/admin/test/og-image.test.ts`, `packages/admin/test/api-og-preview.test.ts`, `packages/admin/test/mcp-editor.test.ts`, `packages/admin/apps/test/link-editor.test.ts`
- Modify: `packages/admin/src/og/fetch.ts`, `packages/admin/src/encoding.ts` (`base64`), `packages/admin/src/mcp/result.ts` (`toolResult(summary, data, options: { jsonText?: boolean } = {})`, default `true`; `mcp-result.test.ts` asserts one text block with `jsonText: false`), `packages/admin/src/api/app.ts` (`registerOgRoutes`), `packages/admin/src/mcp/server.ts` (append `registerEditorTools` before `registerAppResources`), `packages/admin/src/mcp/apps/views.ts` (`'link-editor'`: title `Link editor`, description `Create or edit a link, with a preview of its OpenGraph card.`), test helpers (`EXPECTED_TOOLS` + `open_link_editor`, `preview_open_graph`; annotations RO; openapi `'/api/og-preview': { get: 'previewOpenGraph' }`, operations 31, schema `OgPreview`)

**Interfaces:**
- `og/fetch.ts`: extract the hop loop into `fetchFinal(start: string, signal: AbortSignal, accept: string): Promise<Response | 'blocked_url' | 'network' | 'status' | 'too_many_redirects'>` used by `fetchOpenGraph` (behavior unchanged, its tests unchanged) and by `fetchOgImage(url: string, opts: { timeoutMs?: number } = {}): Promise<{ image: { url: string; dataUrl: string } | null; failure: OgImageFailure | null }>` with `OgImageFailure = 'blocked_url' | 'timeout' | 'network' | 'status' | 'not_image' | 'too_large' | 'too_many_redirects'`, `OG_IMAGE_MAX_BYTES = 524288`, `OG_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']` (the media type before `;`, lowercased), accept `image/png,image/jpeg,image/gif,image/webp;q=0.9,*/*;q=0.1`, a `content-length` above the cap → `too_large` without reading, a body over the cap → `too_large` (stream cancelled), `dataUrl = data:<type>;base64,<base64(bytes)>`, `url` = the final URL; logs `slingshot: og image fetch failed` with `{ reason }` only. `encoding.ts`: `base64(bytes: Uint8Array): string` (standard alphabet, padded).
- `og/schemas.ts`: `OgPreviewQuery = z.object({ destination: HttpUrl.optional(), image: HttpUrl.optional() }).openapi('OgPreviewQuery')`; `OgPreviewSchema = z.object({ og: OgFieldsSchema.nullable(), failure: z.string().nullable(), image: z.object({ url: z.string(), dataUrl: z.string() }).nullable(), imageFailure: z.string().nullable() }).openapi('OgPreview')`.
- `og/preview.ts`: `previewOpenGraph(query: { destination?: string; image?: string }): Promise<OgPreview>` — neither → `400 invalid_request` `Name a destination or an image.`; a destination → `fetchOpenGraph`; the image URL is `query.image ?? og.image`; fetch it with `fetchOgImage` when there is one.
- `api/og.ts`: `GET /og-preview`, operationId `previewOpenGraph`, tag `links`, query `OgPreviewQuery`, 200 `OgPreviewSchema`, 400, 401, `no-store`.
- `mcp/tools/editor.ts` `registerEditorTools`:
  - `open_link_editor`: input `z.strictObject({ id: z.uuid().optional(), destination: HttpUrl.optional(), domain: z.string().min(1).max(253).optional() })`, `readOnlyHint: true`, `_meta: appToolMeta('link-editor')`, description `Opens the link editor: an existing link by id, or a new link with an optional destination and domain. Clients with MCP Apps show a form with an OpenGraph preview; others get the link and the domain list.`; result `{ link: Link | null, prefill: { destination: string | null, domain: string | null }, domains: string[] }`; summary `Link editor for <shortUrl>.` or `Link editor for a new link.`; an unknown id → `not_found`.
  - `preview_open_graph`: input `z.strictObject(OgPreviewQuery.shape)`, `readOnlyHint: true`, `_meta: appToolMeta('link-editor', ['app'])`, description `Fetches a destination's OpenGraph card, and its image as a data URL (PNG, JPEG, GIF or WebP, at most 512 KiB), for the link editor's preview. Nothing is stored.`; `toolResult(summary, data, { jsonText: false })` so the image is not sent twice; summary `OpenGraph preview: <title or "no title">.` or `OpenGraph preview failed: <failure>.`
- Editor app: `model.ts` holds `EditorState { mode: 'create' | 'edit'; link: LinkData | null; domains: string[]; form: Record<string, string>; tags: string[]; preview: { status: 'idle' | 'loading' | 'ready' | 'error'; og: OgView | null; imageDataUrl: string | null; failure: string | null }; saving: boolean; error: string | null; saved: string | null }`; form keys use the CSV column names (`domain`, `slug`, `destination`, `title`, `status`, `utm_*`, `starts_at`, `expires_at`, `expired_destination`, `og_passthrough`, `og_*_override`); `createArgs(state): Record<string, unknown>` (empty optional fields omitted, `status` as a number, `utm`/`ogOverrides` only non-empty keys, `tags` when not empty, `ogPassthrough` boolean); `updateArgs(state): Record<string, unknown> | null` (`{ id, …changed }` with `null` for a cleared nullable field, `utm`/`ogOverrides` with only changed keys, `tags` when the set changed; `null` when nothing changed). Every action first merges `ctx.form` into `state.form`. Actions: `add-tag` (reads `form.new_tag`, trims, skips duplicates, at most 20), `remove-tag` (`data-tag`), `preview` (`preview_open_graph` with `{ destination, image? }` from the form), `save` (create → `create_link`, edit → `update_link`; `null` args → `saved: 'No changes.'`); a saved link switches to edit mode and shows `Saved <shortUrl>`. `afterToolResult` in edit mode with an effective image (`ogOverrides.image ?? og.image`) calls `preview_open_graph` with `{ image }` only. The card shows title (override, else fetched, else link title), description, site name and the image only when `isImageDataUrl`.

- [ ] **Step 1: Write the failing tests**
  - `og-image.test.ts` (`mockFetch`): a PNG (8 bytes) → `dataUrl` `data:image/png;base64,iVBORw0KGgo=` for bytes `89 50 4E 47 0D 0A 1A 0A`; `image/jpeg; charset=binary` accepted; `text/html` and `image/svg+xml` → `not_image`; `content-length: 600000` → `too_large` and the body is not read; a 524,289-byte stream → `too_large`; exactly 524,288 → ok; a redirect to `http://127.0.0.1/x` → `blocked_url`; 404 → `status`; a stalled body with `timeoutMs: 50` → `timeout`; a failure logs only the reason; `base64` of `[]`, one, two and three bytes.
  - `api-og-preview.test.ts`: destination page with `og:image` → `og.title`, `image.dataUrl`; `?image=` only → `og: null`, image fetched; neither → `400 invalid_request`; a page fetch failure → `failure` set, `og` empty fields; `Cache-Control: no-store`.
  - `mcp-editor.test.ts`: `open_link_editor` with an id → `link.id`, `domains` sorted hostnames, summary; with no args → `link: null`, `prefill` nulls; with another account's id → tool error `not_found`; `preview_open_graph` content has exactly one text block and `structuredContent.image.dataUrl`; `tools/list` `preview_open_graph._meta.ui.visibility` `['app']`, `open_link_editor._meta.ui.resourceUri` the editor URI.
  - `link-editor.test.ts`: create mode lists the domains; Save sends `create_link` with exactly `{ domain: 'aconn.me', destination: 'https://www.example.com/', title: 'T' }` for those three fields filled; edit mode, title changed → `update_link` `{ id, title: 'New' }`; clearing `expires_at` → `{ id, expiresAt: null }`; adding tag `b` → `{ id, tags: ['a', 'b'] }`; `utm_source` changed → `{ id, utm: { source: 'x' } }`; no change → no call and `No changes.`; a tool error shows `slug_taken: …`; Preview calls `preview_open_graph` with the form's destination and renders the title and an `<img>` with the data URL; a result whose `dataUrl` is `https://…` renders no `<img>`; a failure shows `No preview: timeout`; an OG title `<script>` is escaped; edit mode with a stored image triggers one `preview_open_graph` call with `{ image }` only.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** `npm run typecheck -w packages/admin && npm run test:coverage -w packages/admin` → PASS, 100.
- [ ] **Step 5: Commit** — title `feat(admin): add the link editor app`, bullets `- add open_link_editor and the app-only preview_open_graph tool`, `- fetch OpenGraph images under ADR 0015 as data URLs`, `- add GET /api/og-preview`, footer `related #7`.

### Task 9: CLI CSV commands

**Files:**
- Create: `packages/cli/src/commands/csv.ts`; test `packages/cli/test/csv.test.ts`
- Modify: `packages/cli/src/slingshot/client.ts`, `packages/cli/src/slingshot/types.ts`, `packages/cli/src/main.ts` (`COMMANDS.csv`, USAGE line `  csv             Export links as CSV, dry-run an edited CSV, confirm the plan` and a second line `                  (csv export --out <file>, csv dry-run <file>, csv confirm <planId> <digest>)`), `packages/cli/test/slingshot-client.test.ts`, `packages/cli/test/main.test.ts`

**Interfaces:**
- Client: `exportCsv(filter: { domain?: string; tag?: string; q?: string }): Promise<string>` — `GET /api/bulk/export?<query>` with `accept: text/csv`, the existing retry policy, the body read as text; a non-2xx JSON error becomes `ApiError` like the JSON calls. `csvDryRun(csv: string): Promise<CsvPlanView>` — `POST /api/bulk/csv/dry-run` with the default retry (a dry run writes only a plan). `confirmPlan(planId: string, digest: string): Promise<BulkResultView>` — `POST /api/bulk/<planId>/apply`, the `ONCE` policy (a retried confirm after a lost answer would only get `409 plan_applied`). `CsvPlanView` and `BulkResultView` are declared in `types.ts` and narrowed with `isObj`; an unexpected shape throws `UNEXPECTED_ANSWER`.
- `csv(args, deps): Promise<number>`: subcommand `export` (`--out` required, `--domain`, `--tag`, `--q`, `--api-url`; writes the text with `writeFile(resolve(deps.cwd, out), text, 'utf8')`; prints `Wrote <out> (<bytes> bytes).`), `dry-run <file>` (`readFile` relative to `deps.cwd`; an unreadable file → `UsageError` `Cannot read <file>.`), `confirm <planId> <digest>`; any other or missing subcommand → `UsageError` `Usage: slingshot csv export|dry-run|confirm`.
- Dry-run output, one line each, in row order: `Row <n>  <shortUrl>  <field>: <before|(empty)> -> <after|(empty)>`; `Row <n>  new  <shortUrl or "random slug on <domain>">`; `Row <n>  error  <code>[ (<column>)]: <message>`; then `Dry run: <c> changes on <l> links, <n> new links, <e> errors, <u> unchanged. Nothing was written.`; then, when the plan has items, `To apply: slingshot csv confirm <planId> <digest>` and `The plan expires at <expiresAt>.` Exit 1 when `errors` is not empty, else 0.
- Confirm output: `Applied: Row <n> <shortUrl>` (row omitted when absent), `Refused: Row <n> <shortUrl or "(new link)"> <code>: <message>`, then `Applied <a>, refused <r>.`; exit 1 when any refused.

- [ ] **Step 1: Write the failing tests** (`fakeFetch`, a temp dir as `deps.cwd`): export writes the exact body and prints bytes, sends `domain`/`tag`/`q` query keys, refuses without `--out` (exit 2); `401` → exit 1 with the API message; dry-run prints the lines above for a plan with one change, one create with `shortUrl: null`, one error with a column, and exits 1; a plan with no items prints no `To apply` line; dry-run of a missing file → exit 2; confirm prints applied and refused and exits 1, and is sent once even on a 503 (no retry); an unknown subcommand → exit 2; `main.test.ts` USAGE lists `csv`; client tests for the three methods including a malformed answer.
- [ ] **Step 2: Run** `npm test -w packages/cli` → FAIL. **Step 3: Implement.** **Step 4: Run** `npm run typecheck -w packages/cli && npm run test:coverage -w packages/cli` → PASS, 100.
- [ ] **Step 5: Commit** — title `feat(cli): export, dry-run and confirm CSV edits`, bullets `- add slingshot csv export, csv dry-run and csv confirm`, `- print the diff and the exact confirm command`, footer `related #7`.

### Task 10: Docs, ADRs and whole-issue verification

**Files:**
- Create: `docs/adrs/0021-mcp-apps-are-self-contained-views-served-by-the-admin-worker.md`, `docs/adrs/0022-csv-bulk-edit-format-and-apply.md`
- Modify: `docs/adrs/README.md` (both rows; 0021 under the architecture table with keywords `ui://`, `text/html;profile=mcp-app`, `_meta.ui`, AppBridge, esbuild, `views.gen.ts`, happy-dom; 0022 with RFC 4180, BOM, formula guard, `updated_at`, `bulk_plan`, limits), `docs/adrs/0020-bulk-changes-are-stored-dry-run-plans.md` (plan items union, `row`, nullable refused `linkId`/`shortUrl`, `createLink` `batchId`, CSV reuse; keep status), `docs/adrs/0015-outbound-opengraph-fetching-policy.md` (image fetch: types, 512 KiB, data URL, not stored), `docs/adrs/0019-the-mcp-server-is-a-stateless-agents-sdk-handler.md` (Follow-Up: done in #7, link the issue; the PR link is added by the controller), `packages/admin/README.md`, `packages/cli/README.md`, `CLAUDE.md` (Build & Dev: `npm run apps:build -w packages/admin  # build the MCP App views into src/mcp/apps/views.gen.ts (gitignored); typecheck and test run it first`), `.claude/rules/TYPESCRIPT.md` (a paragraph under "Workers and library packages": browser views live in `packages/admin/apps/`, are type-checked by `tsconfig.apps.json`, tested by `vitest.apps.config.mts` in happy-dom, and bundled by esbuild into the gitignored `views.gen.ts` that the Worker imports; nothing is emitted to `dist/`), `.claude/rules/WORKERS.md` (section "MCP App views": views get data only through MCP tools, make no network request, declare no `_meta.ui.csp` domains without an ADR, and render every value through the escaping `html` tag)

`packages/admin/README.md`: the Tools table gains the four tools (count 32); new sections "MCP Apps" (Decision 3's table, the CSP note, text results for hosts without apps) and "Bulk edit by CSV" (flow, Decision 14's columns, encoding and formula guard, row numbers, limits and why, row error codes, confirm refusals, a curl example); the REST and error-code tables gain the three routes and `invalid_csv`, `too_many_rows`, `too_many_changes`, `too_many_fetches`; "Stats and reports" documents `cutovers`; "OpenGraph" the image limits; a "Developing the views" note. `packages/cli/README.md`: the three `csv` commands with an example session.

- [ ] **Step 1: Write the ADRs and docs** as listed (prose unwrapped, `1.` lists, no instance values).
- [ ] **Step 2: Lint docs by eye** — no hard-wrapped prose added; every new link resolves (`ls` each relative target).
- [ ] **Step 3: Whole-issue verification in a clean clone**

```bash
rm -rf /private/tmp/claude-501/s/686246206061/scratchpad/verify-007
git clone --quiet "$(git rev-parse --show-toplevel)" /private/tmp/claude-501/s/686246206061/scratchpad/verify-007
cd /private/tmp/claude-501/s/686246206061/scratchpad/verify-007 && git checkout --quiet issue-007-mcp-apps-csv
npm ci
npm run typecheck && npm test
for p in core redirect admin cli; do npm run test:coverage -w "packages/$p"; done
npm run typecheck:scripts && npm run test:scripts
npm run lint:workflows && npm run lint:workflows:security && npm run actions:lock:verify
git status --porcelain   # expected: empty (views.gen.ts is ignored)
```

  Expected: every command exits 0; all coverage summaries 100 (admin prints two: Worker and apps).
- [ ] **Step 4: Commit** — title `docs: document MCP Apps and CSV bulk edit`, bullets `- add ADRs 0021 and 0022 and amend 0015, 0019 and 0020`, `- document the apps, CSV bulk edit and csv commands`, `- note the views build in CLAUDE.md and the rules`, footer `closes #7`.
