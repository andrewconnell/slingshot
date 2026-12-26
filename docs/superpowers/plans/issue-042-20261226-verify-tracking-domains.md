# Verify Tracking Domains Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `slingshot verify` compares short.io domains that serve tracking pages, survives rate limits, and accepts query parameters in a different order.

**Architecture:** A pure parser reads the refresh URL out of a page. `probe.ts` uses it for short.io only and retries `429`. `commands/verify.ts` owns the compare rules, the counts, the stop and the recording guard.

**Tech Stack:** TypeScript, Node 22, Vitest. No new dependency.

**Spec:** `docs/superpowers/specs/issue-042-20261226-verify-tracking-domains-design.md`

## Global Constraints

- CLI only: no change to `packages/redirect`, `packages/admin` or `import-links`. No runtime dependency.
- `verify-expected.json` and the reports stay at `version: 1`; recordings without `metaRefresh` still load.
- Percent-encoding differences, `%20` against `+` included, still fail.
- At most 4 attempts per probe on `429`; stop after 3 limited slugs in a row with exit `3`, writing nothing.
- Markdown prose is unwrapped, and ordered lists use `1.`.
- Commits follow Conventional Commits, title at most 50 characters, footer `related #42`, then the `Co-Authored-By` line.

Run all commands from the worktree root. Tests: `npm test -w packages/cli -- <file>`.

## Review Focus

1. The refresh tag has its attributes in another order, single quotes or uppercase names: the URL is still found (Task 1).
1. An entity is encoded twice (`&amp;amp;`): it is decoded once, giving `&amp;` (Task 1).
1. The page body drops or times out while being read: the slug is an error and the run continues (Task 2).
1. A parameter value is moved between keys, or repeated keys swap: still a mismatch (Task 3).
1. A tracking page points at the right URL but Slingshot answers `404` or `200`: still a mismatch (Task 3).

## Tasks

### Task 1: Parse a refresh page

**Files:**
- Create: `packages/cli/src/meta-refresh.ts`
- Test: `packages/cli/test/meta-refresh.test.ts`

**Interfaces:**
- Produces: `metaRefreshUrl(html: string): string | null`

- [ ] **Step 1: Write the failing tests**

```ts
const page = (tag: string) => `<html><head><title>x</title>${tag}</head></html>`;
const DEST = 'https://www.example.com/?a=1&b=2';

it.each([
  ['<meta http-equiv="refresh" content="0; url=https://www.example.com/?a=1&amp;b=2">', DEST],
  ["<META CONTENT='0;URL=https://www.example.com/?a=1&#38;b=2' HTTP-EQUIV='Refresh' />", DEST],
  [`<meta http-equiv=refresh content="0; url='https://www.example.com/?a=1&#x26;b=2'">`, DEST],
  ['<meta http-equiv="refresh" content="0; url=https://e.com/?q=&amp;amp;">', 'https://e.com/?q=&amp;'],
])('reads %s', (tag, url) => expect(metaRefreshUrl(page(tag))).toBe(url));

it.each([
  '',
  '<meta charset="utf-8">',
  '<meta http-equiv="refresh" content="30">',
  '<meta http-equiv="refresh" content="0; url=">',
  '<!-- <meta http-equiv="refresh" content="0; url=https://e.com/"> -->',
])('finds nothing in %s', (tag) => expect(metaRefreshUrl(page(tag))).toBeNull());
```

- [ ] **Step 2: Run them.** Expected: FAIL, module not found.
- [ ] **Step 3: Implement `metaRefreshUrl`.** Remove comments, scan `<meta …>` tags, parse attributes case-insensitively (double-quoted, single-quoted, unquoted), and return the first usable URL. Decode `&amp;`, `&lt;`, `&gt;`, `&quot;`, `&apos;` and numeric references in a single pass; leave an unknown or out-of-range reference as it is.
- [ ] **Step 4: Run them.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(cli): parse meta refresh pages`

### Task 2: Probe tracking pages and retry 429

**Files:**
- Modify: `packages/cli/src/probe.ts`
- Test: `packages/cli/test/verify.test.ts` (`describe('probeUrl')`)

**Interfaces:**
- Consumes: `metaRefreshUrl`; `retryDelayMs(429, attempt, retryAfter, now)` from `http.ts`
- Produces:

```ts
export type Observed =
  | { status: number; location: string | null; metaRefresh?: true }
  | { error: string };
export const PROBE_ATTEMPTS = 4;
export const PAGE_LIMIT_BYTES = 512 * 1024;
export const RATE_LIMITED = 'rate limited';
export const UNRECOGNIZED_PAGE = '200 page without a redirect';
export async function probeUrl(
  deps: Deps,
  url: string,
  options?: { headers?: Record<string, string>; readRefresh?: boolean },
): Promise<Observed>;
```

`probeRequest` is unchanged, because the discovery checks use it.

- [ ] **Step 1: Write the failing tests** (`html(tag)` returns a `200` with `content-type: text/html; charset=utf-8`)
  - `reads the refresh URL of a 200 page when asked`: with `readRefresh: true`, equals `{ status: 200, location: DEST, metaRefresh: true }`; without it, `{ status: 200, location: null }`.
  - `reports a 200 without a refresh URL as an error`: `readRefresh: true` gives `{ error: UNRECOGNIZED_PAGE }` for a page without the tag, for `content-type: application/json`, and for a tag that starts after `PAGE_LIMIT_BYTES`.
  - `reports a page body that breaks`: `brokenBodyReply` with an HTML content type and a `TypeError` gives `{ error: 'request failed' }`; a `TimeoutError` `DOMException` gives `{ error: 'timed out' }`. Extend `brokenBodyReply` with an optional third `headers` parameter.
  - `honors Retry-After on a 429`: replies `429` with `retry-after: 7`, then a `301`; the result is the `301` and `deps.sleeps` equals `[7000]`.
  - `backs off and gives up after 4 attempts`: always `429`; the result is `{ error: RATE_LIMITED }`, 4 calls, `deps.sleeps` equals `[30000, 60000, 120000]`.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** Read the body as a stream, stop at `PAGE_LIMIT_BYTES`, then cancel it. Discard the body of each `429`. Move the existing header argument in `commands/verify.ts` to `options.headers`.
- [ ] **Step 4: Run** `npm test -w packages/cli`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(cli): read tracking pages and retry 429s`

### Task 3: Compare and report

**Files:**
- Modify: `packages/cli/src/commands/verify.ts` (`locationHint`, `compareObserved`, `show`, `parseObserved`, `VerifyReport`, `verify`)
- Test: `packages/cli/test/verify.test.ts`

**Interfaces:**
- Consumes: Task 2's `Observed` and `probeUrl`
- Produces:

```ts
export type Accepted = 'reordered' | 'tracking-page';
export function compareObserved(expected: Observed, actual: Observed):
  { match: boolean; hint: string | null; accepted: Accepted[] };
// added to VerifyReport; both hold slugs
reordered: string[];
trackingPages: string[];
```

`accepted` is empty unless `match` is true. A slug can appear in both lists. A slug with no imported link appears in neither.

- [ ] **Step 1: Write the failing `compareObserved` tests** (`meta(url)` is `{ status: 200, location: url, metaRefresh: true }`)

```ts
expect(compareObserved(ok(301, '/p?a=1&b=2#x'), ok(301, '/p?b=2&a=1#x')))
  .toEqual({ match: true, hint: null, accepted: ['reordered'] });
for (const [a, b] of [
  ['/p?a=1&a=2', '/p?a=2&a=1'],
  ['/p?a=1&b=2', '/p?a=2&b=1'],
  ['/p?a=1&b=2', '/q?b=2&a=1'],
  ['/p?a=1&b=2#x', '/p?b=2&a=1#y'],
  ['/p?a=x%20y&b=2', '/p?b=2&a=x+y'],
] as const) expect(compareObserved(ok(301, a), ok(301, b)).match).toBe(false);
expect(compareObserved(ok(301, '/p?a=1&b=2'), ok(302, '/p?b=2&a=1')).match).toBe(false);

for (const status of [301, 302, 307, 308]) {
  expect(compareObserved(meta(DEST), ok(status, DEST)))
    .toEqual({ match: true, hint: null, accepted: ['tracking-page'] });
}
expect(compareObserved(meta('/p?a=1&b=2'), ok(302, '/p?b=2&a=1')).accepted)
  .toEqual(['tracking-page', 'reordered']);
for (const actual of [ok(404, null), ok(200, null), ok(303, DEST), ok(302, `${DEST}x`)]) {
  expect(compareObserved(meta(DEST), actual)).toMatchObject({ match: false, accepted: [] });
}
```

  Update the existing `compareObserved` tests to the new shape, and replace the reorder-hint test with the cases above.

- [ ] **Step 2: Write the failing command tests**
  - Replace `fails on a different query order and says so` with `accepts a different query order and counts it`: exit `0`, report `reordered: ['a']`, stdout `['1 slug matches with its query parameters in a different order.', 'aconn.me: 3 slugs checked, 0 mismatches.']`.
  - `compares a tracking page by its refresh URL`: short.io serves the page for `a`; exit `0`, report `trackingPages: ['a']`, recording entry `a` equals `{ status: 200, location: DEST, metaRefresh: true }`, stdout line `1 slug matches through a short.io tracking page; its redirect status could not be checked.`
  - `shows a tracking page in a mismatch`: Slingshot answers `404`; the line is `MISMATCH a: short.io 200 https://www.example.com/ (meta refresh) | slingshot 404 - (Location missing on one side)`.
  - `--live accepts a recorded tracking page`: the recorded entry has `metaRefresh: true` and the live answer is `301 DEST`; exit `0`.
  - `--live does not read a page body from the live domain`: a live `200` refresh page against that recording exits `1`.
- [ ] **Step 3: Run them.** Expected: FAIL.
- [ ] **Step 4: Implement.** Split the fragment off before the query. For the order rule, stable-sort the raw pairs by raw key and compare the lists. Remove the reorder hint. Pass `readRefresh: true` only for the short.io probe in `--via`. `parseObserved` keeps `metaRefresh` only when it is `true`. For counts above one the lines read `<n> slugs match with their query parameters in a different order.` and `<n> slugs match through a short.io tracking page; their redirect status could not be checked.`, printed before the final summary line.
- [ ] **Step 5: Run** `npm test -w packages/cli`. Expected: PASS.
- [ ] **Step 6: Commit** `feat(cli): accept tracking pages and query order`

### Task 4: Stop on rate limits and protect the recording

**Files:**
- Modify: `packages/cli/src/commands/verify.ts` (`verify`)
- Test: `packages/cli/test/verify.test.ts`

**Interfaces:**
- Consumes: `RATE_LIMITED`, `PROBE_ATTEMPTS`; `RateLimitedError(host, 429, attempts)` from `http.ts`, which `main` already maps to exit `3`

- [ ] **Step 1: Write the failing tests**
  - `stops after 3 rate-limited slugs in a row and writes nothing`: short.io always answers `429` for `a`, `b`, `c`; `verify` rejects with `RateLimitedError`, and neither `verify-expected.json` nor `verify-report-via.json` exists. Through `main`, the exit code is `3`.
  - `counts only consecutive limited slugs`: 5 links where `a`, `b`, `d`, `e` are limited and `c` answers; the run completes with exit `1`.
  - `keeps the earlier recording when most answers are unusable`: an earlier recording exists, and short.io throws for `a` and `b` of three; exit `1`, the recording is unchanged, no `verify-expected.previous.json`, the report exists, and stderr has `2 of 3 short.io answers are unusable, so they were not recorded. Raise --interval-ms and run verify --via again.`
  - `records when exactly half are unusable`: 4 links, 2 throw; the recording is written.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** A slug is limited when either side is `{ error: RATE_LIMITED }`; any other slug resets the count. The error names the host that was limited on the third slug. Unusable means the short.io answer has `error`; skip both recording writes when `unusable * 2 > expectedAnswers.size`. The existing test `records an error from short.io and fails on it` must still pass.
- [ ] **Step 4: Run** `npm test -w packages/cli`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(cli): keep unusable answers out of verify`

### Task 5: Warn and document

**Files:**
- Modify: `packages/cli/src/shortio/types.ts`, `packages/cli/src/commands/inventory.ts`, `packages/cli/src/commands/verify.ts`, `packages/cli/README.md`, `docs/adrs/0017-cutover-verification-through-a-redirect-verify-hostname.md`
- Test: `packages/cli/test/inventory.test.ts`, `packages/cli/test/verify.test.ts`

**Interfaces:**
- Produces, in `shortio/types.ts`:

```ts
export const TRACKING_WARNING =
  "short.io serves this domain's links as tracking pages, which hide their redirect status. Clear the domain's tracking fields in short.io before verify --via to check it.";
```

- [ ] **Step 1: Write the failing tests** (domain fixture `shortioDomain({ integrationGA: 'G-1' })`)
  - `inventory`: the line after `  domain features: domain-tracking-integration` is `  ${TRACKING_WARNING}`; a domain without the feature does not print it.
  - `verify --via`: stderr holds `aconn.me: ${TRACKING_WARNING}` once, sent before the first probe, and the exit code is still `0` when everything matches.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement both warnings.** Expected on rerun: PASS.
- [ ] **Step 4: Update the README.** In *Verify*: tracking pages and the workaround, the unchecked redirect status, the order rule (replacing the strict-compare bullet), the `429` rules and exit `3`, the more-than-half rule, and a larger `--interval-ms` for a domain with thousands of links. In the runbook, clear the tracking fields before the first `--via`. State that a `--live` run before DNS moves fails, rather than passes, on a recorded tracking page, and still writes the live report.
- [ ] **Step 5: Amend ADR 0017.** Add an *Amendments* entry dated 2026-12-26 for issue #42: tracking pages compare by refresh URL against any `301`, `302`, `307` or `308`; query order is accepted, with `mergeQuery` as the cause and an in-place merge as the rejected alternative; mostly unusable answers are not recorded. Point the *Strict compare* rule at the amendment.
- [ ] **Step 6: Verify everything.** Run `npm run typecheck`, `npm test -w packages/cli`, `npm run test:scripts` and `npm run build -w packages/cli`. Expected: all exit `0`.
- [ ] **Step 7: Commit** `feat(cli): warn about short.io tracking domains`
