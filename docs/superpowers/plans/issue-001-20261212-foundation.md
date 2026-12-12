# Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the empty `andrewconnell/slingshot` repo into a working npm workspace that follows andrewconnell.com's conventions (Claude rules, ADRs, superpowers naming, release-please, hardened workflows and their guard tests), with the shared `core` package and the D1 schema built and tested.

**Architecture:** One npm workspace with four packages (`core`, `redirect`, `admin`, `cli`). Repo-level tooling is TypeScript `.mts` run by Node type stripping and tested with `node --test`, ported from andrewconnell.com. The Workers packages test with Vitest in the Workers pool; D1 migrations live in `core` and are applied in tests.

**Tech Stack:** Node 22.18+ / 24.2+, npm workspaces, TypeScript (strict), Vitest + `@cloudflare/vitest-pool-workers`, Wrangler, release-please (manifest mode, GitHub App token), actionlint, zizmor, `gh actions-lock`.

**Spec:** `docs/superpowers/specs/issue-1066-20261212-slingshot-shortlinks-design.md` (copied into this repo by Task 3). Issue: #1.

**Source repo for ports:** `~/repos/andrewconnell.com` (private). "Port" means copy the file, then apply the listed changes. Never copy a link into that repo, an account, zone, database or namespace id, a hostname, or a private marketplace into this public repo; restate decisions instead.

## Global Constraints

- Public repo, MIT. No instance values in the tree: no `account_id`, `routes`, `zone_name`, hostnames, or real D1/KV ids in any `wrangler.*` file; ids are `PLACEHOLDER_SET_BY_BOOTSTRAP`.
- `"engines": { "node": ">=22.18.0 <23 || >=24.2.0" }` in the root `package.json`.
- TypeScript only (ADR, Task 3). Tooling is `.mts`, run as `node scripts/foo.mts`, CLI entry guarded with `if (import.meta.main)`, erasable syntax only, `strict: true`.
- Every third-party `uses:` is pinned `owner/repo@<40-char sha> # vX.Y.Z`. Copy SHAs and tag comments from andrewconnell.com's current workflows; never pin to a tag.
- Every workflow: top-level `permissions: contents: read`; `defaults: run: shell: bash`; checkouts `persist-credentials: false` (except a `filter: blob:none` partial clone, suppressed inline); `${{ }}` from events/inputs reaches `run:` only through `env:`.
- Local composite actions are referenced as `./`, never `$/`.
- Release PR title pattern carries **no** bracket group: `chore: release${component} ${version}`.
- Ordered lists in markdown are numbered `1.` on every item. Prose is unwrapped (one line per paragraph).
- Commits: Conventional Commits, title ≤ 50 chars, bullet body, footer `related #1` (`closes #1` only on the commit that finishes the issue), signed.

## Decisions this plan makes (check before executing)

1. **One release unit for the product** (component `slingshot`, root `.`, tags `slingshot@x.y.z`), not one per package. andrewconnell.com versions each `infra/` unit separately; here the packages ship together, `core` changes would otherwise need dependency-aware release logic that release-please's path matching lacks, and scoped npm names don't fit the "package name is the tag prefix" rule. Same release-please process, same gate, one version.
1. **npm workspaces**, not Yarn 1.
1. **Naming:** folder `packages/<name>`, npm `@andrewconnell/slingshot-<name>`, Worker `slingshot-<name>`, deploy workflow `deploy-slingshot-<name>.yml` (deploy workflows arrive with the Worker issues).
1. **Migrations live in `packages/core/migrations/`**; the admin deploy applies them (later issue).
1. **Squash-only merges**, title from the PR, `delete_branch_on_merge` on, default workflow token read-only (public repo).
1. **Slug rules** (Task 9): `A–Z a–z 0–9 - _ . ~`, 1–128 chars, no leading `.`; case-sensitive; random slugs 7 chars from `23456789abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ`. Issue #5's slug inventory may widen these before the redirect Worker ships.

## Review Focus

1. A real Cloudflare id or a route gets committed to a `wrangler.toml` → the no-committed-ids guard (Task 5) fails.
1. Slug case is folded somewhere (`7YpFM7` vs `7ypfm7`) → `kvLinkKey` and `parsePath` tests (Task 9) pin case preservation.
1. Hostname case differs from the stored domain (`ACONN.me`) → `kvLinkKey` lowercases the hostname only (Task 9).
1. A path with a trailing slash, a `+` suffix, multiple segments or bad percent-encoding → `parsePath` tests (Task 9) cover each.
1. A migration that applies on a fresh database but fails when re-applied, or a slug uniqueness rule that ignores case → schema tests (Task 10) re-apply migrations and insert case-variant slugs.

---

### Task 1: Workspace root

**Files:**
- Create: `package.json`, `tsconfig.base.json`, `tsconfig.scripts.json`, `.gitignore`, `.nvmrc`, `.vscode/settings.json`, `.vscode/extensions.json`
- Modify: `README.md`

**Interfaces:**
- Produces: root scripts `typecheck:scripts`, `test:scripts`, `test` (all workspaces), `typecheck` (all workspaces), `lint:workflows`, `lint:workflows:security`, `actions:lock`, `actions:lock:verify`. Later tasks add their guards under `scripts/` and rely on `test:scripts` running `node --test scripts/*.test.mts`.

- [ ] **Step 1: Root `package.json`**: `"name": "slingshot"`, `"private": true`, `"version": "0.0.0"`, `"license": "MIT"`, `"workspaces": ["packages/*"]`, the engines floor above, and scripts:
  - `typecheck:scripts`: `tsc -p tsconfig.scripts.json`
  - `test:scripts`: `node --test scripts/*.test.mts`
  - `typecheck`: `npm run typecheck --workspaces --if-present`
  - `test`: `npm run test --workspaces --if-present`
  - `lint:workflows`: `actionlint -shellcheck= -ignore 'constant expression "false" in condition'`
  - `lint:workflows:security`: `uvx zizmor@1.32.0 --min-severity medium .`
  - `actions:lock`: `gh actions-lock --no-narrow --ignore-local-actions`
  - `actions:lock:verify`: `gh actions-lock --no-narrow --ignore-local-actions --verify`
  - devDependencies: `typescript`, `@types/node`, `js-yaml`, `@types/js-yaml` (current versions).
- [ ] **Step 2: `tsconfig.scripts.json`**: port andrewconnell.com's (`target es2023`, `module`/`moduleResolution nodenext`, `strict`, `allowImportingTsExtensions`, `erasableSyntaxOnly`, `verbatimModuleSyntax`, `skipLibCheck`, `noEmit`, `types: ["node"]`, include `scripts/**/*.mts`, `scripts/**/*.cts`). `tsconfig.base.json`: `strict`, `target es2022`, `moduleResolution bundler`, `module esnext`, `skipLibCheck`, `noEmit`, `verbatimModuleSyntax`; packages extend it.
- [ ] **Step 3: `.gitignore`**: `.DS_Store`, `node_modules/`, `.build/`, `dist/`, `.wrangler/`, `.dev.vars`, `*.log`, `*.local.*`, `.env`, `.claude/worktrees/`, `.superpowers/`. `.nvmrc`: `22`.
- [ ] **Step 4: `.vscode/`**: rulers `[72, 120]`, markdownlint `MD028` off; recommend the Vitest and ESLint-free TypeScript extensions only.
- [ ] **Step 5: README**: sections Overview (one paragraph from the spec's Intent, without personal details beyond the author), Status (pre-release), Prerequisites, Repository structure, Development, Documentation (links to `docs/`), License. No deploy guide yet (later issues add it).
- [ ] **Step 6: Verify**: `npm install` succeeds and writes `package-lock.json`; `npm run typecheck:scripts` exits 0 (no scripts yet: add `scripts/.gitkeep` only if tsc errors on an empty include, otherwise skip).
- [ ] **Step 7: Commit** `build: set up npm workspace root` with footer `related #1`.

### Task 2: Claude configuration and rules

**Files:**
- Create: `CLAUDE.md`, `.claude/settings.json`, `.claude/rules/{ADR,COMMITS,SUPERPOWERS,MARKDOWN,TYPESCRIPT,WORKERS}.md`, `.claude/commands/squash-merge.md`

- [ ] **Step 1: Port rules as-is**: `ADR.md`, `COMMITS.md`, `MARKDOWN.md` from andrewconnell.com `.claude/rules/`. `SUPERPOWERS.md` as-is except the ADR 0124 link, which points to this repo's ADR from Task 3 ("plans never reach main").
- [ ] **Step 2: `TYPESCRIPT.md`**: port, then drop the Hugo/`src/` and container (`tsc` to `dist/` for ACA) sections; add: Workers packages type-check with `tsc --noEmit` against `@cloudflare/workers-types`; the CLI package builds to `dist/` with `tsc -p tsconfig.build.json` for npm; repo tooling stays `.mts` under `scripts/`.
- [ ] **Step 3: `WORKERS.md`** (new): no instance values in `wrangler.*` (placeholders, substituted in CI; guarded by Task 5); never run `wrangler deploy` or `--remote` commands locally, mutations run in CI; cron weekdays use names (`SUN`), never `0`; Worker logs must not persist invocation logs on the admin Worker (OAuth codes and query strings); coverage uses istanbul in the Workers pool.
- [ ] **Step 4: `CLAUDE.md`**: project overview (from the spec, two paragraphs), commands (the root scripts from Task 1), repo structure, then these sections ported from andrewconnell.com's CLAUDE.md with site specifics removed: Branching Strategy, Commit Conventions, Versioning & Releases (one unit; the single-bracket-group rule and why; `exclude-paths` subtracts, commit type decides; never retitle a release PR), Action pins, Workflow lockfile (including the `lock-local-deps` pattern and "never `$/`"), Workflow security audit (zizmor), Release gate and `[skip infra]` caveats. Add: "release-please renders `related #N` as `closes #N` in the release PR body; check `closingIssuesReferences` before merging it." Point to `docs/build-code-release.md` as the master reference.
- [ ] **Step 5: `.claude/settings.json`**: permissions allow `Edit`, `Write`, `Bash(git *)`, `Bash(gh issue:*)`, `Bash(npm *)`, `Bash(npx vitest *)`, `Bash(npx tsc *)`, `Bash(node scripts/*)`, `Bash(mkdir *)`, `Bash(grep *)`, `Bash(find *)`; deny `Bash(npx wrangler deploy*)`, `Bash(wrangler deploy*)`, `Bash(* --remote*)`. `enabledPlugins`: `superpowers@claude-plugins-official`, `cloudflare@cloudflare` with its `extraKnownMarketplaces` entry exactly as andrewconnell.com declares it. No hooks.
- [ ] **Step 6: `squash-merge.md`**: port andrewconnell.com's `.claude/commands/squash-merge.md`; replace every hard-coded `andrewconnell/andrewconnell.com` with the repo from `gh repo view --json nameWithOwner`; replace the site examples (Hugo env vars, Voitanos refs, shortcode heuristics) with neutral ones; the version-impact step runs `node scripts/which-units.mts` from Task 6.
- [ ] **Step 7: Verify**: `grep -rn "andrewconnell.com/\|accom\|voitanos\|hugo" CLAUDE.md .claude/` returns only intentional mentions (none expected); `node -e 'JSON.parse(require("fs").readFileSync(".claude/settings.json"))'` exits 0.
- [ ] **Step 8: Commit** `docs: add Claude config and repo rules`, `related #1`.

### Task 3: Docs, ADRs and the design

**Files:**
- Create: `docs/README.md`, `docs/adrs/0000-adr-template.md`, `docs/adrs/README.md`, `docs/adrs/0001-…` through `0009-…` (below), `docs/superpowers/specs/issue-1066-20261212-slingshot-shortlinks-design.md`, `docs/superpowers/plans/.gitkeep`, `docs/ci-naming-conventions.md`, `docs/build-code-release.md`, `SECURITY.md`, `CONTRIBUTING.md`

- [ ] **Step 1: Copy the design** from andrewconnell.com PR #1332's branch into `docs/superpowers/specs/`. Edit only: replace private-repo paths and issue links with plain-text references ("the andrewconnell.com repo"), keep the rest verbatim.
- [ ] **Step 2: ADR template and index**: port `0000-adr-template.md` (fix its ordered lists to `1.`). Port the README format (purpose, naming rule, topic tables `| ADR | Title | Status | Keywords |`, footer links) without the "Total ADRs" count.
- [ ] **Step 3: ADRs**, status Accepted, each restating the decision with no links to the private repo:
  - 0001 Cloudflare-only architecture: two Workers, D1 source of truth, KV read-through cache (from the spec's Approaches)
  - 0002 One release unit, release-please manifest mode, GitHub App token (decision 1 above; why not per-package)
  - 0003 Release-gated deploys (port ADR 0042's rule order: version field changed → deploy; pending bump → skip; missing tag → fail; else deploy)
  - 0004 Superpowers plans never reach `main`
  - 0005 Repository code is TypeScript only
  - 0006 Tests gate PRs, not deploys
  - 0007 Workflows get least privilege and a zizmor gate
  - 0008 Workflow dependencies are locked in `actions.lock`
  - 0009 Naming: folder, npm name, Worker name, workflow (decision 3 above)
- [ ] **Step 4: `docs/ci-naming-conventions.md`**: port rules R1–R7 and the add/rename procedure; drop the Hugo params section and guard check 5; prefixes `CLOUDFLARE`, `CI`, `OAUTH`, `NPM`; banned abbreviations `CF`, `SLINGSHOT`.
- [ ] **Step 5: `docs/build-code-release.md`**: port the structure (flow, versioning, release gate, deploy targets, skip markers, runbook, failure modes, reference), single unit, no Hugo or visuals; commit titles have no Gitmoji. Deploy targets and npm publish are marked "arrives with issues #2–#5".
- [ ] **Step 6: `SECURITY.md`** (report privately through GitHub's private vulnerability reporting; supported version: latest release) and **`CONTRIBUTING.md`** (Conventional Commits, signed commits, issue-first, tests required, the guard scripts).
- [ ] **Step 7: Verify**: `grep -rn "github.com/andrewconnell/andrewconnell.com" docs/` returns nothing; every ordered list uses `1.` (`grep -rnE '^\s*[2-9]\. ' docs/ CLAUDE.md .claude/` returns nothing outside code fences).
- [ ] **Step 8: Commit** `docs: add ADRs, design and release docs`, `related #1`.

### Task 4: Workflow guard tests

**Files:**
- Create: `scripts/actions-pinned.test.mts`, `scripts/composite-action-metadata.test.mts`, `scripts/actions-lock-local-deps.test.mts`, `scripts/zizmor-version.test.mts`, `scripts/typescript-only.mts`, `scripts/typescript-only.test.mts`

- [ ] **Step 1: Port the five tests and `typescript-only.mts`** from andrewconnell.com `scripts/` unchanged except paths. `typescript-only.mts` starts with an empty `ALLOWLIST`; if its stale-entry check rejects an empty list, make it accept one.
- [ ] **Step 2: Run** `npm run test:scripts`. Expected: the pin, metadata and lock-local-deps tests pass vacuously (no workflows yet); `zizmor-version` FAILS (no `test-scripts.yml` yet). That failure is fixed by Task 7; note it, don't stub it.
- [ ] **Step 3: Commit** `test: add workflow and TypeScript guards`, `related #1`.

### Task 5: Settings registry and no-committed-ids guard

**Files:**
- Create: `.github/settings-names.json`, `scripts/settings-names/{check,convention,scan}.mts`, `scripts/settings-names.test.mts`, `scripts/no-committed-ids.mts`, `scripts/no-committed-ids.test.mts`

**Interfaces:**
- Produces: `findCommittedIds(files: string[]): Violation[]` where `Violation = { file: string; line: number; reason: 'account_id' | 'routes' | 'zone_name' | 'database_id' | 'kv_id' }`.

- [ ] **Step 1: Write the failing test** `no-committed-ids.test.mts`:
  - a `wrangler.toml` fixture with `database_id = "PLACEHOLDER_SET_BY_BOOTSTRAP"` and KV `id = "PLACEHOLDER_SET_BY_BOOTSTRAP"` → `[]`
  - `database_id = "2f6c0b1e-…"` (any non-placeholder) → one violation `database_id`
  - `account_id = "…"` → `account_id`; a `[[routes]]` table → `routes`; `zone_name =` → `zone_name`
  - the repo scan (`git ls-files 'packages/*/wrangler.*'`) returns `[]`
- [ ] **Step 2: Run** `node --test scripts/no-committed-ids.test.mts`: FAIL (module missing).
- [ ] **Step 3: Implement `findCommittedIds`** with a line scanner (no TOML parser dependency); `main()` scans tracked `packages/*/wrangler.*` and exits 1 on any violation.
- [ ] **Step 4: Run**: PASS.
- [ ] **Step 5: Port settings-names**: `check`, `convention`, `scan` from andrewconnell.com without `hugo-params.mts` and without check 5; `PREFIXES = ['CLOUDFLARE', 'CI', 'OAUTH', 'NPM']`, `BANNED = ['CF', 'SLINGSHOT']`, `ENV_WORDS = ['PRODUCTION', 'PREVIEW']`. Seed `.github/settings-names.json` with `CI_RELEASE_PLEASE_APP_CLIENT_ID` (var) and `CI_RELEASE_PLEASE_APP_PRIVATE_KEY` (secret, `source` naming the GitHub App); later issues add Cloudflare and OAuth settings. Port the test, adjusting fixtures to these settings.
- [ ] **Step 6: Run** `npm run test:scripts`: all pass except the known `zizmor-version` failure.
- [ ] **Step 7: Commit** `test: add settings registry and id guards`, `related #1`.

### Task 6: Release tooling

**Files:**
- Create: `release-please-config.json`, `.release-please-manifest.json`, `scripts/which-units.mts`, `scripts/which-units.test.mts`, `scripts/release-title-pattern.test.mts`, `.github/actions/check-pending-release/action.yml`

**Interfaces:**
- Produces: `node scripts/which-units.mts --base <ref> --head <ref> --title "<t>"`, `--check-paths`, `--pending --unit .` (exit 2 = missing tag), consumed by Task 7's `version-advisor.yml` and by later deploy workflows through `check-pending-release` (inputs `unit`, `before`, `force`; outputs `deploy`, `reason`).

- [ ] **Step 1: Config**: top-level keys exactly as andrewconnell.com (`$schema`, `separate-pull-requests: true`, `include-component-in-tag: true`, `include-v-in-tag: false`, `tag-separator: "@"`, `draft: false`); one package `"."` with `release-type: node`, `component: slingshot`, `pull-request-title-pattern: "chore: release${component} ${version}"`, `exclude-paths: [".claude", ".superpowers", "docs"]`. Manifest `{ ".": "0.0.0" }`.
- [ ] **Step 2: Port `which-units.mts`** unchanged; **rewrite `which-units.test.mts`** for this config: reads one component `slingshot`; `feat:` touching `packages/core/src/x.ts` → minor; `docs:` → none; `fix:` touching only `docs/` → none (excluded); `feat!:` → major; non-conventional title touching `packages/` → error; `--check-paths` passes.
- [ ] **Step 3: Port `release-title-pattern.test.mts`**; replace the `component === 'site'` exemption with an assertion that no configured pattern contains `[`.
- [ ] **Step 4: Port `check-pending-release/action.yml`** unchanged (it reads the unit's `package.json` at `.`).
- [ ] **Step 5: Run** `npm run test:scripts` and `node scripts/which-units.mts --check-paths`: pass (except known `zizmor-version`).
- [ ] **Step 6: Commit** `build: add release-please and release gate`, `related #1`.

### Task 7: CI workflows, Dependabot, issue templates, lockfile

**Files:**
- Create: `.github/workflows/test-scripts.yml`, `.github/workflows/test-packages.yml`, `.github/workflows/release-please.yml`, `.github/workflows/version-advisor.yml`, `.github/actions/setup-build-env/action.yml`, `.github/dependabot.yml`, `.github/zizmor.yml`, `.github/ISSUE_TEMPLATE/{config,generic,bug}.yml`, `.github/workflows/actions.lock`, `scripts/package-tests-coverage.test.mts`

- [ ] **Step 1: `setup-build-env`**: `actions/setup-node` (pinned) with `node-version` input (default `22.x`) and `cache: npm`, then `npm ci`. Each `run:` step has `shell: bash`; every input has a `description:`.
- [ ] **Step 2: `test-scripts.yml`**: port andrewconnell.com's four jobs (`test`: checkout, setup-build-env, `npm run typecheck:scripts`, `npm run test:scripts`; `zizmor` with `version: 1.32.0`, `min-severity: medium`, `advanced-security: true` (public repo: free Code Scanning), `annotations: true`; `actions-lock` installing `github/gh-actions-lock --pin v0.4.1` and running the verify flags; `lock-local-deps` `if: false` listing `setup-build-env`'s remote refs). Triggers `pull_request` (opened, reopened, synchronize) and `push: main`, no paths filter. Exclude `release-please--**` branches from any non-main push trigger.
- [ ] **Step 3: `test-packages.yml`**: port `test-infra.yml`'s shape: `env.ALL_PACKAGES` JSON list (`core`, `redirect`, `admin`, `cli`), `dorny/paths-filter` with `predicate-quantifier: every`, each package filter `[packages/<p>/**, !packages/<p>/**/*.md]` **plus** `packages/core/**` for every package, a `workflow` filter meaning all; matrix runs `npm ci`, `npm run typecheck -w packages/<p> --if-present`, `npm run test:coverage -w packages/<p>`; coverage summary and `coverage-<p>` upload; roll-up job `package-tests` (`if: always()`, fails on failure or cancellation). No Postgres job.
- [ ] **Step 4: `package-tests-coverage.test.mts`**: port `infra-test-coverage.test.mts`'s assertions for `packages/*`: `ALL_PACKAGES`, the filter keys and each package's `test:coverage` script agree.
- [ ] **Step 5: `release-please.yml` and `version-advisor.yml`**: port unchanged apart from config paths (GitHub App token with `permission-contents: write`, `permission-pull-requests: write` only).
- [ ] **Step 6: `dependabot.yml`**: port the github-actions block verbatim (`directories: [/, /.github/actions/*]`, monthly, cooldown 7, prefix `ci`, one group); add `npm` at `/`, monthly, cooldown 7, prefix `build`, groups `dev-dependencies` (`dependency-type: development`) and `production-dependencies`. `zizmor.yml`: `rules: self-repository: disable: true` with a comment on why (`./` plus `lock-local-deps`, ADR 0008).
- [ ] **Step 7: Issue templates**: port `config.yml` and `generic.yml`, replacing the site examples with neutral ones; add `bug.yml` (what happened, expected, steps, version, deployment: self-hosted or not).
- [ ] **Step 8: Lockfile**: `npm run actions:lock`, then `npm run actions:lock:verify` exits 0.
- [ ] **Step 9: Verify**: `npm run lint:workflows` clean; `npm run lint:workflows:security` reports nothing at medium or above; `npm run test:scripts` all pass (including `zizmor-version` now); the local-path check from andrewconnell.com's CLAUDE.md prints only `OK`.
- [ ] **Step 10: Commit** `ci: add test, release and lint workflows`, `related #1`.

### Task 8: Package skeletons

**Files:**
- Create: `packages/{core,redirect,admin,cli}/{package.json,tsconfig.json,README.md}`, `packages/{redirect,admin}/wrangler.toml`, `packages/{core,redirect,admin}/vitest.config.mts`, `packages/cli/vitest.config.mts`, `packages/{redirect,admin}/src/index.ts`, `packages/cli/src/main.ts`, one smoke test per package

**Interfaces:**
- Produces: package names `@andrewconnell/slingshot-{core,redirect,admin,cli}`, all `"private": true` except `cli` (published later, issue #5), versions `0.0.0`; scripts `typecheck`, `test`, `test:coverage` in each; Workers bindings `DB` (D1), `LINKS` (KV), `EVENTS` (Analytics Engine) declared in both `wrangler.toml` files.

- [ ] **Step 1: Pick versions**: latest `@cloudflare/vitest-pool-workers` and the Vitest major it supports; use that same Vitest major in every package (one hoisted copy). Current `wrangler`, `@cloudflare/workers-types`, `@vitest/coverage-istanbul` for Workers packages and `@vitest/coverage-v8` for `cli`.
- [ ] **Step 2: `wrangler.toml`** for `redirect` and `admin`: `name = "slingshot-<p>"`, `main = "src/index.ts"`, a current `compatibility_date`, `workers_dev = false`, `preview_urls = false`, `[observability] enabled = true`; admin adds `[observability.logs] invocation_logs = false`. D1 `binding = "DB"`, `database_name = "slingshot"`, `database_id = "PLACEHOLDER_SET_BY_BOOTSTRAP"`, `migrations_dir = "../core/migrations"`; KV `binding = "LINKS"`, `id = "PLACEHOLDER_SET_BY_BOOTSTRAP"`; Analytics Engine `binding = "EVENTS"`, `dataset = "slingshot_events"`. No routes, no account.
- [ ] **Step 3: Vitest configs**: Workers packages use `defineWorkersConfig` with `wrangler.configPath`, D1 migrations read with `readD1Migrations` into a `TEST_MIGRATIONS` binding and applied in a setup file; istanbul coverage to `.build/coverage`, reporters `text-summary`, `cobertura`, `lcov`. `core` uses the Workers pool too (its tests need D1). `cli` uses plain Vitest with v8 coverage.
- [ ] **Step 4: Smoke tests**: `redirect` and `admin` `fetch` handlers return `501 Not Implemented` for now, asserted with `SELF.fetch('https://example.test/')`; `cli` `main()` prints usage and returns 0.
- [ ] **Step 5: Run** `npm install && npm run typecheck && npm test` from the root: all pass; `node scripts/no-committed-ids.mts` exits 0; `npm run test:scripts` passes `package-tests-coverage`.
- [ ] **Step 6: Commit** `build: add package skeletons`, `related #1`.

### Task 9: `core` link rules

**Files:**
- Create: `packages/core/src/slug.ts`, `packages/core/src/path.ts`, `packages/core/src/kv.ts`, `packages/core/src/types.ts`, `packages/core/src/index.ts`, tests beside each under `packages/core/test/`

**Interfaces:**
- Produces:
  - `isValidSlug(slug: string): boolean`
  - `randomSlug(length?: number /* default 7 */, rng?: (n: number) => Uint8Array): string`
  - `parsePath(pathname: string): ParsedPath` where `ParsedPath = { kind: 'root' } | { kind: 'link' | 'preview' | 'qr'; slug: string } | { kind: 'well-known'; name: string } | { kind: 'invalid' }`
  - `kvLinkKey(hostname: string, slug: string): string` → `link:<lowercased hostname>:<slug>`
  - `kvDomainKey(hostname: string): string` → `domain:<lowercased hostname>`
  - `LinkRecord` (KV value): `{ v: 1; id: string; destination: string; status: 301 | 302 | 307 | 308; utm?: Partial<Record<'source' | 'medium' | 'campaign' | 'term' | 'content', string>>; startsAt?: string; expiresAt?: string; expiredDestination?: string; ogPassthrough: boolean; og?: { title?: string; description?: string; image?: string; siteName?: string } }`
  - `DomainRecord`: `{ v: 1; id: string; rootDestination?: string; fallback: { kind: 'redirect'; url: string } | { kind: 'not-found' } }`
  - `parseLinkRecord(json: unknown): LinkRecord | null` (narrows untrusted KV data; `null` on anything else)

- [ ] **Step 1: Write the failing tests**:
  - `isValidSlug`: true for `7YpFM7`, `a`, `spfx-li`, `a.b~c_d`, 128 × `a`; false for `''`, 129 × `a`, `.hidden`, `a+b`, `a/b`, `a b`, `é`.
  - `randomSlug()` length 7, every char in the alphabet from decision 6; with a fixed `rng` returns a fixed string; `isValidSlug(randomSlug())` true.
  - `parsePath`: `/` → root; `/7YpFM7` and `/7YpFM7/` → link `7YpFM7` (case kept); `/abc+` → preview `abc`; `/abc+qr` → qr `abc`; `/.well-known/api-catalog` → well-known `api-catalog`; `/a/b` → invalid; `/a%2Bb` → invalid (decodes to `a+b`); `/%E0%A4%A` (bad encoding) → invalid; `/a%7Eb` → link `a~b`.
  - `kvLinkKey('ACONN.me', '7YpFM7')` → `link:aconn.me:7YpFM7`; `kvLinkKey('aconn.me','7YpFM7') !== kvLinkKey('aconn.me','7ypfm7')`.
  - `parseLinkRecord`: a valid record round-trips; `v: 2`, missing `destination`, a non-`http(s)` destination, status `200` → `null`.
- [ ] **Step 2: Run** `npm test -w packages/core`: FAIL (modules missing).
- [ ] **Step 3: Implement** the signatures above. `randomSlug` draws from `crypto.getRandomValues` by default and rejects bytes ≥ the largest multiple of the alphabet length (no modulo bias). `parsePath` decodes each segment once with `decodeURIComponent` inside a try/catch.
- [ ] **Step 4: Run**: PASS; coverage thresholds set to the measured baseline, floored.
- [ ] **Step 5: Commit** `feat(core): add slug, path and KV record rules`, `related #1`.

### Task 10: D1 schema

**Files:**
- Create: `packages/core/migrations/0001_initial.sql`, `packages/core/test/schema.test.ts`

**Interfaces:**
- Produces tables (snake_case, `TEXT` ids as UUIDs, times as ISO-8601 `TEXT`): `account`, `identity` (unique `provider, subject`), `domain` (unique `hostname`, stored lowercase), `link` (unique `domain_id, slug`, **case-sensitive**, i.e. no `COLLATE NOCASE`; `shortio_id` unique when not null), `tag`, `link_tag`, `template`, `click_daily` (PK `link_id, date, source`), `click_breakdown` (PK `link_id, period, dimension, value, source`, where `period` is a date or `all`), `not_found_daily` (PK `domain_id, path, date`), `api_token` (unique `token_hash`), `change_log`. Columns follow the spec's data model section; foreign keys `ON DELETE CASCADE` from link children to `link`.

- [ ] **Step 1: Write the failing tests** (Workers pool, migrations applied in setup):
  - every table above exists (`sqlite_master`)
  - inserting `link` slugs `7YpFM7` and `7ypfm7` on the same domain both succeed; inserting `7YpFM7` twice fails
  - inserting domain `aconn.me` twice fails
  - deleting a link removes its `link_tag` and `click_daily` rows
  - `click_daily` rejects a second row with the same `link_id, date, source`, accepts the same day with source `shortio` and `edge`
  - re-running `applyD1Migrations` is a no-op (no error)
- [ ] **Step 2: Run**: FAIL (no migration).
- [ ] **Step 3: Write `0001_initial.sql`** with `PRAGMA foreign_keys` reliance documented in a comment (D1 enforces foreign keys by default).
- [ ] **Step 4: Run** `npm test -w packages/core`: PASS.
- [ ] **Step 5: Commit** `feat(core): add initial D1 schema`, `related #1`.

### Task 11: Repository settings (operator step, confirm before running)

**Files:** none (GitHub settings via `gh api`; record the commands in `docs/build-code-release.md` → Runbook).

- [ ] **Step 1: Ask Andrew to confirm** before any of the commands below: they change the live repo.
- [ ] **Step 2: Merge settings**: squash only, `squash_merge_commit_title=PR_TITLE`, `squash_merge_commit_message=COMMIT_MESSAGES`, `delete_branch_on_merge=true`, wiki and projects off.
- [ ] **Step 3: Actions settings**: `sha_pinning_required=true`; default workflow permissions `read`, `can_approve_pull_request_reviews=false`; fork PR workflows require approval for first-time contributors; artifact and log retention 60 days.
- [ ] **Step 4: Security**: secret scanning and push protection on; private vulnerability reporting on.
- [ ] **Step 5: Ruleset "Lockdown main"** on the default branch: `non_fast_forward`, `required_signatures`, `pull_request` (0 approvals, `allowed_merge_methods: ["squash"]`), required status checks `test`, `zizmor`, `actions-lock`, `package-tests`; bypass: repository admin only.
- [ ] **Step 6: Release-please App**: Andrew installs the existing release-please GitHub App on this repo and sets `CI_RELEASE_PLEASE_APP_CLIENT_ID` (var) and `CI_RELEASE_PLEASE_APP_PRIVATE_KEY` (secret).
- [ ] **Step 7: Verify**: `gh api repos/andrewconnell/slingshot/rulesets` shows the ruleset active; `gh api repos/andrewconnell/slingshot` shows the merge settings.

### Task 12: Finish

- [ ] **Step 1: ADR check** (`.claude/rules/ADR.md`): list any decisions made during execution that Task 3's ADRs don't cover; confirm with Andrew before writing.
- [ ] **Step 2: Full verification** from a clean clone of the branch: `npm ci && npm run typecheck && npm test && npm run typecheck:scripts && npm run test:scripts && npm run lint:workflows && npm run lint:workflows:security && npm run actions:lock:verify`.
- [ ] **Step 3: Open the PR** against `main`, title `build: bootstrap repo conventions and core` (it bumps nothing: `build`), body listing what landed and `closes #1`. The plan file is deleted by `/squash-merge` before merge.
