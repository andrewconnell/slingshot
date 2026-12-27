# CLI Cutover Rough Edges Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make `inventory` show progress, stop short.io's root and catch-all links from failing `import-links` and `verify --via` by themselves, and warn about cached DNS in the runbook.

**Architecture:** One helper, `isCoveredSlug`, names the two slugs that the domain's settings serve. `import-links` uses it for the exit code and a warning, and `verify --via` uses it to compare real answers. `inventory` writes progress through `deps.err`.

**Tech Stack:** TypeScript, Vitest (plain Node), `packages/cli` only.

**Spec:** `docs/superpowers/specs/issue-061-20261227-cli-cutover-rough-edges-design.md`

## Global Constraints

- Progress and warnings go to stderr (`deps.err`). Existing stdout lines do not change.
- `import-report.json` keeps its shape: covered links stay `skipped` with reason `invalid-slug`.
- Covered slugs are exactly `""` and `*`. A `null` slug is not covered.
- Targeting calls stay sequential. No new runtime dependency.
- Prose is unwrapped, one line per paragraph. Ordered lists number every item `1.`.
- Commits: Conventional Commits, title of 50 characters or fewer, lowercase bullets, `related #61`, then the `Co-Authored-By` line.
- Before Task 1, run `npm install` in the worktree.

## Review Focus

- A covered link next to an ordinary skipped link: exit `1` (Task 2).
- An earlier import whose short.io slug later became `*`: Slingshot still serves the old slug, so exit `1` (Task 2).
- A domain with a redirect `fallback` and no `rootDestination`: the root is served, so no warning (Task 2).
- A root or `*` link whose answers differ, such as `301` against `302`: still a mismatch (Task 3).
- A domain with exactly 100 links: no redundant `100 of 100` line (Task 1).

---

### Task 1: `inventory` progress

**Files:**
- Modify: `packages/cli/src/commands/inventory.ts:41-54`, `packages/cli/README.md` (command table, runbook `inventory` step)
- Test: `packages/cli/test/inventory.test.ts`

**Interfaces:**
- Produces: nothing used by later tasks.

- [ ] **Step 1: Write the failing tests**

```ts
const many = (n: number) =>
  Array.from({ length: n }, (_, i) => shortioLink({ idString: `l${i}`, path: `s${i}` }));

it('prints progress per domain on stderr', async () => {
  const { deps } = setup({
    domains: [domainA, domainB],
    links: { 101: many(201), 202: many(1) },
  });
  await inventory([], deps);
  expect(deps.stderr).toEqual([
    'aconn.me: listing links',
    'aconn.me: 201 links, checking targeting',
    'aconn.me: 100 of 201 links checked',
    'aconn.me: 200 of 201 links checked',
    'other.example: listing links',
    'other.example: 1 link, checking targeting',
  ]);
});

it('prints no running count after the last link', async () => {
  const { deps } = setup({ domains: [domainA], links: { 101: many(100) } });
  await inventory([], deps);
  expect(deps.stderr).toEqual([
    'aconn.me: listing links',
    'aconn.me: 100 links, checking targeting',
  ]);
});
```

- [ ] **Step 2: Run `npm test -w packages/cli -- test/inventory.test.ts`.** Expected: both new tests FAIL with an empty `stderr`.
- [ ] **Step 3: Print the lines in the per-domain loop** with `deps.err` and `plural`, with `const PROGRESS_EVERY = 100`.
- [ ] **Step 4: Run the same command.** Expected: PASS, the existing stdout tests included.
- [ ] **Step 5: Update the README.** The command table says that progress goes to stderr. The runbook step becomes `slingshot inventory --domain b.example.test`, with `--domain` repeated for each domain being cut over, and says that a run without `--domain` makes two short.io calls per link, one after the other, for every short.io domain, so thousands of links can take half an hour or more. The runbook's opening line says to run `inventory` for every domain being cut over first.
- [ ] **Step 6: Commit** as `fix(cli): show inventory progress`.

### Task 2: `import-links` exit code and warning

**Files:**
- Modify: `packages/cli/src/shortio/types.ts`, `packages/cli/src/slingshot/client.ts:143-156`, `packages/cli/src/commands/import-links.ts`, `packages/cli/README.md` ("What the import skips", exit-code table, the "Right before cutover" step), `docs/adrs/0016-short-io-migration-runs-through-an-archived-idempotent-cli.md`
- Test: `packages/cli/test/shortio-types.test.ts`, `packages/cli/test/slingshot-client.test.ts:157`, `packages/cli/test/import-links.test.ts`

**Interfaces:**
- Produces: `isCoveredSlug(slug: string | null): boolean`, exported from `src/shortio/types.ts`.
- Produces: `getDomain(hostname: string): Promise<{ hostname: string; rootDestination: string | null; fallbackUrl: string | null } | null>`. `fallbackUrl` is set only when the API's `fallback` is `{ kind: 'redirect', url }`. A missing field reads as `null`.

- [ ] **Step 1: Write the failing tests**

```ts
// shortio-types.test.ts
it('covers only the root and catch-all slugs', () => {
  expect(['', '*'].map(isCoveredSlug)).toEqual([true, true]);
  expect([null, 'a', '**', '/'].map(isCoveredSlug)).toEqual([false, false, false, false]);
});

// import-links.test.ts
const rootLink = shortioLink({ idString: 'lnk_r', path: '' });
const catchAll = shortioLink({ idString: 'lnk_c', path: '*' });
const args = ['--domain', 'aconn.me'];
const URL_ = 'https://www.example.com/';
const domain = (rootDestination: string | null, fallback: unknown) =>
  jsonReply(200, { hostname: 'aconn.me', rootDestination, fallback });
const toUrl = { kind: 'redirect', url: URL_ };
const none = { kind: 'not-found' };

it('exits 0 when only the root and catch-all links are skipped', async () => {
  const { deps } = setup({ shortio: [first, rootLink, catchAll], domain: domain(URL_, toUrl) });
  expect(await importLinks(args, deps)).toBe(0);
  expect(deps.stderr).toEqual([]);
  expect(readArchive(deps, 'aconn.me', 'import-report.json').counts.skipped).toBe(2);
});

it('exits 1 when another link is skipped too', async () => {
  const { deps } = setup({ shortio: [rootLink, plus], domain: domain(URL_, toUrl) });
  expect(await importLinks(args, deps)).toBe(1);
});

it('warns when nothing on the domain serves a covered link', async () => {
  const { deps } = setup({ shortio: [first, rootLink, catchAll], domain: domain(null, none) });
  expect(await importLinks(args, deps)).toBe(0);
  expect(deps.stderr).toEqual([
    'aconn.me: short.io has a root link, but the Slingshot domain has no rootDestination or redirect fallback, so / will answer 404.',
    'aconn.me: short.io has a catch-all link (*), but the Slingshot domain has no redirect fallback, so unknown slugs will answer 404.',
  ]);
});

it('does not warn about the root when the fallback serves it', async () => {
  const { deps } = setup({ shortio: [rootLink], domain: domain(null, toUrl) });
  expect(await importLinks(args, deps)).toBe(0);
  expect(deps.stderr).toEqual([]);
});

it('exits 1 when Slingshot still serves an earlier import of a covered link', async () => {
  const run1 = setup({ shortio: [first] });
  await importLinks(args, run1.deps);
  const { deps } = setup({
    shortio: [shortioLink({ idString: 'lnk_1', path: '*' })],
    slingshot: existingFor(bodies(run1.calls, 'POST')),
    domain: domain(URL_, toUrl),
  });
  expect(await importLinks(args, deps)).toBe(1);
});
```

In `slingshot-client.test.ts`, the `getDomain` test expects `{ hostname: 'aconn.me', rootDestination: null, fallbackUrl: null }` for the current reply. Add one reply with both fields set and expect both values.

- [ ] **Step 2: Run `npm test -w packages/cli -- test/shortio-types.test.ts test/slingshot-client.test.ts test/import-links.test.ts`.** Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** In `import-links.ts`, count the skipped links that are covered and have no earlier import, and exit `1` when `counts.skipped` is greater than that count, or on a failed or unparsed link. Print the warnings after the summary lines, on a dry run too.
- [ ] **Step 4: Run the same command.** Expected: PASS.
- [ ] **Step 5: Update the docs.** In the README, "What the import skips" excludes the two covered slugs from exit `1`, names the setting that serves each, and mentions the warning. The "Right before cutover" step and the exit-code table match. ADR 0016 gets a dated amendment (2026-12-27, #61) with the same rule.
- [ ] **Step 6: Commit** as `fix(cli): pass import with root or catch-all`.

### Task 3: `verify --via` compares covered slugs

**Files:**
- Modify: `packages/cli/src/commands/verify.ts` (the `!imported.has(slug)` branch and the doc comment of `verify`), `packages/cli/README.md` ("Verify", second bullet), `docs/adrs/0017-cutover-verification-through-a-redirect-verify-hostname.md` (Amendments)
- Test: `packages/cli/test/verify.test.ts`

**Interfaces:**
- Consumes: `isCoveredSlug(slug: string | null): boolean` from `src/shortio/types.ts`.

- [ ] **Step 1: Write the failing tests**

```ts
const covered = (status: number) => ({
  shortio: onShortio('a', 'b', 'c', '', '*'),
  routes: Object.fromEntries(
    ['', '*'].flatMap((slug) => [
      [shortio(slug), () => redirect(status, DEST)],
      [viaUrl(slug), () => redirect(302, DEST)],
    ]),
  ),
});

it('passes root and catch-all links whose answers match', async () => {
  const { deps } = setup(covered(302));
  expect(await verify(via, deps)).toBe(0);
  expect(deps.stdout).toEqual(['aconn.me: 5 slugs checked, 0 mismatches.']);
});

it('reports root and catch-all links whose answers differ', async () => {
  const { deps } = setup(covered(301));
  expect(await verify(via, deps)).toBe(1);
  expect(deps.stdout).toContain(`MISMATCH *: short.io 301 ${DEST} | slingshot 302 ${DEST}`);
  expect(deps.stdout).toContain(`MISMATCH (root): short.io 301 ${DEST} | slingshot 302 ${DEST}`);
});
```

- [ ] **Step 2: Run `npm test -w packages/cli -- test/verify.test.ts`.** Expected: both FAIL, with `no imported Slingshot link` in the output.
- [ ] **Step 3: Implement.** Apply the not-imported rule only when `!isCoveredSlug(slug)`. Print the empty slug as `(root)` in both `MISMATCH` lines. The report keeps `""`.
- [ ] **Step 4: Run the same command.** Expected: PASS.
- [ ] **Step 5: Update the docs.** The README bullet and a dated ADR 0017 amendment (2026-12-27, #61) say that the two slugs are compared on their answers, and that Slingshot answers both with `302`, so a short.io `301`, `307` or `308` is a mismatch: change it on short.io or accept it.
- [ ] **Step 6: Commit** as `fix(cli): compare root and catch-all answers`.

### Task 4: Runbook notes on cached DNS, and the full check

**Files:**
- Modify: `packages/cli/README.md` (the `domain attach --replace-records` and `verify --discovery` steps, "Check the records")

- [ ] **Step 1: Add the `--discovery` warning** to the runbook step and to "Check the records": do not run it until `domain attach` prints `Created …` for the records or `already published`. An early run makes public resolvers such as `1.1.1.1` cache a negative answer for the `_agents` names for up to the zone's SOA minimum (30 minutes on Cloudflare), and `--discovery` keeps failing after the records exist.
- [ ] **Step 2: Add the local-resolver note** to the attach step: a local resolver, such as a home router, can keep the old short.io CNAME for its full TTL, so the two-minute document wait can time out on the operator's machine although the domain is cut over. Wait out the TTL, then run `domain attach` again.
- [ ] **Step 3: Run `npm run typecheck`, `npm test -w packages/cli`, `npm run test:scripts` and `npm run build -w packages/cli`.** Expected: all exit `0`.
- [ ] **Step 4: Commit** as `docs(cli): warn about cached dns at cutover`.
