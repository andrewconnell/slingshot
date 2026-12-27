# CSV Duplicate Guard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Refuse a CSV row that would create a second random-slug link like one that already exists, at the dry run and again at confirm.

**Architecture:** One lookup in `packages/admin/src/links/duplicates.ts` finds the newest link on a domain with the same destination and UTM values. `dryRunCsv` and `applyBulk` both call it for creates without a slug and refuse a match as `possible_duplicate`. The plan and result shapes do not change, so REST, MCP, the diff view and the CLI show it as they show any refusal.

**Tech Stack:** TypeScript, Cloudflare Workers, D1, Vitest (Workers pool, happy-dom, Node).

**Spec:** `docs/superpowers/specs/issue-027-20261227-csv-duplicate-guard-design.md`

## Global Constraints

- Work in `.claude/worktrees/issue-027-csv-duplicate-guard` on branch `issue-027-csv-duplicate-guard`. Run commands from its root.
- No migration, no new plan or result field, no override flag.
- The guard applies only to CSV create rows with an empty slug. `createLink` itself is unchanged.
- Match: same domain id, same stored destination, same five UTM values, with absent equal to `NULL`. Compare exactly (case-sensitive).
- Refusal: code `possible_duplicate`, and exactly this message, with the existing link's short URL: `<shortUrl> already has this destination and these UTM values. Remove the row, or give it a slug to create another link.`
- TypeScript only. Never run `wrangler deploy` or any `--remote` command.
- Markdown prose is unwrapped, one line per paragraph. Ordered lists number every item `1.`.
- Commits follow Conventional Commits: title at most 50 characters, lowercase bullets, `related #27` and then the `Co-Authored-By` line in the footer.

## Review Focus

1. Several existing links match: the message names the newest one (Task 1).
1. A row sets some UTM cells and leaves the others empty: it matches only a link with those values and `NULL` for the rest (Task 1).
1. The domain was deleted after the dry run: the confirm still refuses with `unknown_domain`, not `possible_duplicate` or a fault (Task 2, existing tests).
1. An earlier row of the same plan changes a link's destination to the one a later row creates: the create still applies (Task 2).
1. The file spells the destination differently from the stored URL (`https://www.example.com` against `https://www.example.com/`): it still matches (Task 1).

---

### Task 1: Refuse duplicates at the dry run

**Files:**
- Create: `packages/admin/src/links/duplicates.ts`
- Modify: `packages/admin/src/csv/service.ts` (`checkCandidate` and its comment)
- Test: `packages/admin/test/api-bulk-csv.test.ts`

**Interfaces:**
- Consumes: `shortUrlOf(hostname, slug)` from `src/links/read.ts`; `PlanCreateInput` from `src/bulk/schemas.ts`.
- Produces, in `src/links/duplicates.ts`:

```ts
// The refusal for a create without a slug when domain already has a
// link with the same destination and UTM values, or null. exceptIds
// are links to ignore. The newest match is named.
export async function duplicateRefusal(
  ctx: ServiceContext,
  domain: { id: string; hostname: string },
  input: Pick<PlanCreateInput, 'destination' | 'utm'>,
  exceptIds?: readonly string[], // default []
): Promise<ApiFailure | null>;
```

- [ ] **Step 1: Install dependencies and get a clean baseline**

Run: `npm install && npm test -w packages/admin && npm test -w packages/cli`
Expected: PASS. If it fails, stop and report.

- [ ] **Step 2: Write the failing tests**

Add a `describe('POST /api/bulk/csv/dry-run duplicate guard')` block that uses the file's `setup`, `dryRun`, `createLinkViaApi` and `createDomainViaApi`:

```ts
const HEADER =
  'id,domain,slug,destination,utm_source,utm_medium,utm_campaign,utm_term,utm_content\n';
const refusalFor = (row: number, shortUrl: string) => ({
  row,
  linkId: null,
  column: null,
  code: 'possible_duplicate',
  message: `${shortUrl} already has this destination and these UTM values. Remove the row, or give it a slug to create another link.`,
});
```

Tests, each with a seeded link created with `openGraph: 'skip'`:

1. `refuses an empty-slug row that matches a link, and plans the rest`: seed `https://www.example.com/dup`; send one row for `/dup` and one for `/fresh`. Assert `errors` equals `[refusalFor(2, seeded.shortUrl)]` and `creates.map((c) => c.row)` equals `[3]`.
1. `matches a destination spelled differently`: seed `https://www.example.com/`, already done by `setup()` through link `b`; send `https://www.example.com` with no UTM. Assert one `possible_duplicate` error.
1. `names the newest of several matches`: seed two links to `/dup`, then set the first one's `created_at` to `2020-01-01T00:00:00.000Z` with `env.DB`. Assert the message names the second.
1. `does not refuse a row that differs in one UTM value`: seed `/dup` with `utm: { source: 'news', medium: 'email' }`. Send rows with (`news`, `email`), (`news`, empty), (`News`, `email`), and (`news`, `email`, campaign `x`). Assert `errors` holds only row 2.
1. `does not refuse a slugged row, another domain, or another account's link`: seed `/dup` on the account's first domain and `/other` on a second account's domain. Send `/dup` with slug `mine`, `/dup` on a second domain of the account, and `/other` on the first domain. Assert `errors` equals `[]`.
1. `plans two identical new rows`: send two `/fresh` rows. Assert `errors` equals `[]` and two `creates`.

- [ ] **Step 3: Run the tests and see them fail**

Run: `npx vitest run test/api-bulk-csv.test.ts -t "duplicate guard"` in `packages/admin`
Expected: tests 1 to 4 FAIL because `errors` is empty; 5 and 6 pass.

- [ ] **Step 4: Implement `duplicateRefusal`**

One `SELECT slug FROM link` filtered by `domain_id = ?`, `destination = ?`, each `utm_*` column with `IS ?` (so `NULL` matches `NULL`), and `id NOT IN (SELECT value FROM json_each(?))`, with `ORDER BY created_at DESC, id DESC LIMIT 1`. Bind `input.utm?.<key> ?? null`.

- [ ] **Step 5: Call it from `checkCandidate`**

After the domain check, when `candidate.kind === 'create'` and `slug === null`, return the refusal if there is one. Extend the function's comment to name this check.

- [ ] **Step 6: Run the admin tests and type check**

Run: `npm test -w packages/admin && npm run typecheck -w packages/admin`
Expected: PASS. If an older test now gets `possible_duplicate`, give its row a destination no seeded link has; do not weaken the guard.

- [ ] **Step 7: Commit**

Title: `feat(admin): refuse duplicate csv creates`

### Task 2: Check again at confirm

**Files:**
- Modify: `packages/admin/src/bulk/service.ts` (`applyBulk` and its comment)
- Test: `packages/admin/test/bulk-plan-items.test.ts`

**Interfaces:**
- Consumes: `duplicateRefusal` from Task 1; `findAccountDomain(ctx, hostname)`, already imported.
- Produces: no new exports.

- [ ] **Step 1: Write the failing tests**

Add a `describe('applyBulk duplicate guard')` block using `createItem`, `updateItem` and `storeAndApply`:

1. `refuses a random-slug create that matches a link made since, and applies the rest`: seed a link to `DEST`; apply `[createItem(host, 2, undefined), createItem(host, 3, 'New-1')]`. Assert `refused` equals `[{ linkId: null, shortUrl: null, row: 2, code: 'possible_duplicate', message: <the exact message with the seeded shortUrl> }]` and `applied` holds only row 3.
1. `applies two identical random-slug creates of one plan`: assert two applied rows with different `linkId`s and no refusals.
1. `ignores a link an earlier row of the plan changed`: seed a link to `https://www.example.com/before`; apply an update item that sets `destination: DEST` with `openGraph: 'skip'`, then `createItem(host, 3, undefined)`. Assert both apply.
1. `leaves no duplicate after a confirm that failed partway`: with `storePlan` and `applyBulk`, apply a create for `DEST`, then a create whose destination is `'not a url'` (`checkNoLoop` throws a `TypeError`, which is a fault and not a refusal). Assert the call rejects. Then post a CSV through `callApi` with empty-slug rows for `DEST` and `https://www.example.com/second`. Assert only row 2 is refused, as `possible_duplicate`. Confirm the new plan, with `mockFetch` serving `/second`, and assert the domain has exactly one link to each destination.

- [ ] **Step 2: Run the tests and see them fail**

Run: `npx vitest run test/bulk-plan-items.test.ts -t "duplicate guard"` in `packages/admin`
Expected: test 1 FAILS because row 2 is applied; the others pass.

- [ ] **Step 3: Implement the check in `applyBulk`**

In the create branch, inside the existing `try` and right before `createLink`: when `item.input.slug === undefined`, find the domain with `findAccountDomain(ctx, item.input.domain)`. If it exists, call `duplicateRefusal` with `result.applied.map((a) => a.linkId)` as `exceptIds`, and throw the failure it returns so the existing `catch` records it. If the domain is `null`, or the item names none, go on to `createLink`, which refuses it itself. Extend the comment to say why the check repeats: a cut-off confirm may still have been running during this plan's dry run.

- [ ] **Step 4: Run the admin tests and type check**

Run: `npm test -w packages/admin && npm run typecheck -w packages/admin`
Expected: PASS, including the existing `unknown_domain` tests for random-slug creates.

- [ ] **Step 5: Commit**

Title: `feat(admin): recheck csv duplicates at confirm`

### Task 3: Replace the old warnings and document the rule

**Files:**
- Modify: `packages/admin/apps/bulk-diff/model.ts`, `packages/admin/src/mcp/tools/csv.ts`, `packages/admin/src/mcp/tools/bulk.ts`, `packages/cli/src/commands/csv.ts`
- Modify: `packages/admin/README.md`, `packages/cli/README.md`, `docs/adrs/0021-mcp-apps-are-self-contained-views-served-by-the-admin-worker.md`, `docs/adrs/0022-*.md`
- Test: `packages/admin/apps/test/bulk-diff.test.ts`, `packages/admin/test/mcp-csv.test.ts`, `packages/cli/test/csv.test.ts`

**Interfaces:**
- Consumes: the `possible_duplicate` code and message from Task 1.
- Produces: final copy only.

- [ ] **Step 1: Change the tests to the new copy**

- `bulk-diff.test.ts`: the timeout text is `The confirm did not answer in time, and some changes may have been applied. Run the dry run again to check.` and the failure text is `The confirm failed, and some changes may have been applied. Run the dry run again to check.` Add a CSV plan error with `code: 'possible_duplicate'` and assert the view shows its message.
- `mcp-csv.test.ts`: rename the test to `say that a row matching an existing link is refused`. `csv_dry_run` contains `A row that creates a link with an empty slug is refused as possible_duplicate when the domain already has a link with the same destination and UTM values: remove the row, or give it a slug to create another link.` `bulk_confirm` contains `After a confirm that failed or was cut off, some changes may have been applied: run the dry run again, which refuses the rows that already created a link.` Neither contains `not protected` or `second create`.
- `csv.test.ts` (CLI): `MAYBE_APPLIED` keeps only its first line. Add a dry-run test with a `possible_duplicate` error on row 2 that asserts the line `Row 2  error  possible_duplicate: <message>` and exit code `1`.

- [ ] **Step 2: Run the tests and see them fail**

Run: `npm test -w packages/admin; npm test -w packages/cli`
Expected: the changed copy assertions FAIL. The two new error-display tests pass, because those surfaces already show any code.

- [ ] **Step 3: Change the copy in the four source files**

Delete both `EMPTY_SLUG_WARNING` constants, their comments and the CLI's `deps.err(EMPTY_SLUG_WARNING)`. Replace the old sentences in the two tool descriptions with the ones in Step 1.

- [ ] **Step 4: Update the READMEs**

- `packages/admin/README.md`, row errors table, after `slug_taken`: `possible_duplicate`, column `null`, a new link with an empty slug when the domain already has a link with the same destination and UTM values; remove the row, or give it a slug to create another link.
- `packages/admin/README.md`, "Confirming a CSV plan": say that the confirm repeats the check and ignores links it created or changed itself. Rewrite the end of the last paragraph: a new link with an empty slug now shows as `possible_duplicate`. State the three known limits from the spec.
- `packages/admin/README.md`, "Bulk diff" bullet, and `packages/cli/README.md`, last confirm paragraph: remove the warning and name `possible_duplicate` instead.

- [ ] **Step 5: Amend the ADRs**

- ADR 0022: add `possible_duplicate` to the "Cross-row checks" rule and the recheck to the "Confirm" rule. In "Limits", change the create cost from 7 to at most 9 D1 queries (the domain lookup and the match) and keep the conclusion that 100 items fit. Add an `## Amendments` section in the style of ADR 0014, dated with the day of the change, that covers the rule, why UTM values are part of the match, the rejected warning and idempotency key, and the remaining race. Link issue #27.
- ADR 0021, "Bulk diff" bullet: remove the clause about the empty-slug warning.

- [ ] **Step 6: Check that no old wording is left**

Run: `grep -rnE "not protected from a second|no such guard and shows|EMPTY_SLUG_WARNING|nothing stops a second" packages docs/adrs --exclude-dir=node_modules --exclude-dir=dist --exclude=views.gen.ts`
Expected: no output.

- [ ] **Step 7: Run everything**

Run: `npm run typecheck && npm test && npm run typecheck:scripts && npm run test:scripts`
Expected: PASS.

- [ ] **Step 8: Commit**

Title: `feat: replace the csv duplicate warnings`
