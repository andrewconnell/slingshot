# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Slingshot is a self-operated shortlink service that runs entirely on Cloudflare. It is open source (MIT), multi-domain, and built as a product from day one, with a data model that can later hold separate customers. It replaces a hosted shortlink service with one you own and operate on your own Cloudflare account, so you keep your links and their data. It is designed to be friendly to AI agents: an MCP server with MCP Apps is the primary way to manage it, built on a REST API that the CLI and a future dashboard also use, and agents can discover the API and MCP server on their own through `/.well-known` documents and DNS records. Slugs are case-sensitive and case is never changed or folded.

Two Workers split the work. The redirect Worker serves the shortlink domains from KV, a disposable read-through cache, falling back to D1 on a miss and recording each click to Analytics Engine, and it contains no auth code. The admin Worker (Hono plus the Cloudflare Agents SDK) serves the REST API, the MCP server, OAuth sign-in, discovery documents, and the crons. D1 is the source of truth for everything. The repo is one npm workspace with four packages: `core` (shared types, validation schemas, slug rules, D1 queries, and the KV record shape), `redirect`, `admin`, and `cli` (the short.io migration commands, cutover verification, the DNS-AID records that `domain attach` writes, and CSV export, dry run and confirm; an esbuild bundle published to npm as `@andrewconnell/slingshot-cli`; it talks to the REST API, short.io and Cloudflare, and `verify` also probes the shortlink domains, the verify hostname and, with `--discovery`, DNS-over-HTTPS). The whole product is a single release unit with one version. This repo is public: no account ids, zones, routes, hostnames, or real D1 or KV ids are committed, and each Worker's `cloudflare.config.ts` reads them from the environment that CI sets at deploy time. See ADR [0001](docs/adrs/0001-cloudflare-only-architecture.md).

## Build & Dev Commands

```bash
npm install                      # install every workspace's dependencies
npm run typecheck                # type-check every workspace package (tsc --noEmit); a Worker package first regenerates its binding types
npm run types -w packages/redirect  # write the binding types to .cloudflare/types/ (gitignored)
npm run build -w packages/redirect  # bundle a Worker with cf build into .cloudflare/output/ (gitignored); placeholders without instance values
npm run apps:build -w packages/admin  # build the MCP App views into src/mcp/apps/views.gen.ts (gitignored); typecheck and test run it first
npm test                         # run every workspace package's tests (Vitest; Workers pool, plain Node for cli)
npm run build -w packages/cli    # bundle the CLI to packages/cli/dist/slingshot.mjs with esbuild (no runtime dependencies)
npm run typecheck:scripts        # type-check scripts/**/*.mts and site/scripts/**/*.mts (tsconfig.scripts.json, noEmit)
npm run test:scripts             # node --test on the tests in scripts/, scripts/settings-names/ and site/scripts/ (repo guards and tooling tests)
npm run lint:workflows           # actionlint over .github/workflows
npm run lint:workflows:security  # zizmor over .github/ at medium severity and above
npm run actions:lock             # regenerate .github/workflows/actions.lock (gh actions-lock)
npm run actions:lock:verify      # verify the lockfile without rewriting it
```

Repo tooling is TypeScript run directly by Node type stripping: `node scripts/foo.mts`. See `.claude/rules/TYPESCRIPT.md`.

## Repo Structure

```text
packages/<name>/   core, redirect, admin, cli
site/              product site, its own npm package outside the workspace
scripts/           repo tooling and guard tests (.mts)
docs/              documentation, specs, and ADRs (docs/adrs/)
.github/           workflows and composite actions
.claude/           Claude Code settings, rules, and commands
```

The product site in `site/` has its own lockfile and commands, which the root `npm install`, `typecheck` and `test` do not cover: run them in `site/`. Its page copies blocks of `docs/setup.md` into `llms.txt`. See [`docs/site.md`](docs/site.md).

The product site's response headers, its content policy and its markdown answers come from a Cloudflare Worker shared by the project sites, not from this repo. Never try to set a header in `site/`. Before you add a third-party host to the site, have it added to the shared content policy. See [`docs/site.md`](docs/site.md#how-the-site-is-served).

Naming is uniform: folder `packages/<name>`, npm package `@andrewconnell/slingshot-<name>`, Cloudflare Worker `slingshot-<name>`. See ADR [0009](docs/adrs/0009-naming-conventions.md).

## Rules

Topic-specific rules live in `.claude/rules/`: `ADR.md`, `COMMITS.md`, `MARKDOWN.md`, `SUPERPOWERS.md`, `TYPESCRIPT.md`, `WORKERS.md`. They are project instructions and take precedence over skill defaults.

## Branching Strategy

`main` is the base for all work.

- Branch work from `main` in a worktree: `git worktree add <path> -b <branch> main`
- PRs target `main`: `gh pr create --base main`
- Merges are squash-only, and the squash title comes from the PR title. Use `/squash-merge`.

## Commit Conventions

Conventional Commits. Link work items in the footer: `related #123` for most commits, `closes #123` or `fixes #123` only when the commit alone resolves the issue. See `.claude/rules/COMMITS.md`. Skip CI: `[skip ci]`, on hand-written commits only (never on a release PR or commit). It is the only skip marker this repo uses; see [`docs/build-code-release.md`](docs/build-code-release.md) section 5.

## Versioning & Releases

> **Master reference:** [`docs/build-code-release.md`](docs/build-code-release.md) — the end-to-end release process with flow diagrams, the release-gate decision tree, deploy targets, a runbook, and recovery steps for the known failure modes. This section is the condensed rule set.

The whole product is one release unit: component `slingshot`, root `.`, tags `slingshot@x.y.z`. The packages ship together, so they share one version (ADR [0002](docs/adrs/0002-one-release-unit-for-the-product.md)). release-please (manifest mode) derives the version from squash-merge Conventional Commit titles: `feat`→minor, `fix`/`perf`/`revert`→patch, `!` or `BREAKING CHANGE:`→major. **`chore`, `docs`, `refactor`, `style`, `test`, `ci`, and `build` do not bump** — a hidden-only commit set produces no release at all, not a patch. If a refactor changes behavior, title it `fix:` or `feat:`.

`exclude-paths` in the root package's `release-please-config.json` removes whole directories from the release (`docs/`, `site/`, `.claude/`, `.superpowers/`). Exclusion is **directory-based only**: release-please matches a path prefix (`<path>/`), never file equality, so a root-level file like `README.md` or `CLAUDE.md` is NOT (and cannot be) path-excluded. What keeps a docs-only edit to those files from cutting a release is the **commit type** (`docs:` and `chore:` are hidden, so no release), not the exclude list. Don't add a bare filename to `exclude-paths` expecting it to work. The direction of causation matters: **the bump is decided by commit type; `exclude-paths` only subtracts.** A path being listed is not what causes a bump, and a `docs:` change under a listed path still bumps nothing.

**Deploys are release-gated** (ADR [0003](docs/adrs/0003-release-gated-deploys.md)). A deploy runs only when the product is not sitting on unreleased commits that would bump its version; the release commit itself always deploys. A pending bump therefore holds every deploy until the standing release PR merges. Cadence: merge the standing release PR promptly, because merging it is a prerequisite for deploying, not bookkeeping. `[skip ci]` is unusable on a release PR or commit — it would skip release-please's own release job.

**A `pull-request-title-pattern` carries NO bracket group.** release-please re-parses its own generated title when the release PR merges, and that is how it recovers the version to tag. The parser shipped in every published `release-please-action` (v4 through v5) escapes only the **first** `[` and the **first** `]`. A second group compiles as a regex character class, the anchored pattern can never match, and the release train stalls **silently**: no tag, no GitHub release, the PR stuck on `autorelease: pending`, and every later run re-finds and re-fails on that same PR while still reporting `success`. This repo's pattern carries no bracket group at all: `chore: release${component} ${version}`. A guard test round-trips the configured pattern through the shipped parser and fails the build if it regresses. Upstream fixed this on release-please `main`, but it is unreleased, so do not assume an action bump lifts the constraint.

**Never retitle a release PR.** The title is how release-please recovers the version after the merge. Editing it (even a typo fix) can break the parse and stall the release train the same way.

**`related #N` becomes `closes #N` in the release PR body.** release-please renders `related #N` trailers as `closes #N` in the release PR body. Before merging a release PR, check its `closingIssuesReferences` (`gh pr view <n> --json closingIssuesReferences`) so merging it does not close an issue that is not done.

Config lives in `release-please-config.json` + `.release-please-manifest.json`, both path-keyed. `npm run test:scripts` runs the `scripts/` and `site/scripts/` tests. `node scripts/which-units.mts --base origin/main --head HEAD --title "<t>"` previews a bump locally (use `origin/main`, not a local `main`, which can be stale; `/squash-merge` and the PR-check workflow both diff against `origin/main`). `--check-paths` verifies every configured path still exists, and `--pending --unit .` reports bumping commits since the last release tag.

## CI/CD

> See [`docs/build-code-release.md`](docs/build-code-release.md) for the deploy flow as a diagram, the gate's decision tree, and the runbook.

GitHub Actions tests every PR and every push to `main`, and deploys Workers only through the release gate. Two workflows deploy Workers, both release-gated, both skipping unless the variable `CI_DEPLOY_ENABLED` is `true`, both building with `cf build` and uploading with `cf deploy --prebuilt` (ADR [0032](docs/adrs/0032-workers-are-built-and-deployed-with-the-cloudflare-cli.md)), both taking the ids, the plain vars and the optional OpenTelemetry logs destination from secrets through the build step's environment, checked and masked by `scripts/check-instance-values.mts`, and neither attaching routes or domains (see `docs/build-code-release.md`). `deploy-slingshot-redirect.yml` deploys the redirect Worker. `deploy-slingshot-admin.yml` deploys the admin Worker: it applies the D1 migrations first, then deploys with the allow-list, the analytics token and the client secrets in a `--secrets-file` (see `.claude/rules/WORKERS.md`). The product site is separate: `site-pages.yml`, `site-agent-checks.yml` and `site-monitor.yml` publish, scan and watch it with no release gate, and every job in them skips unless the variable `CI_SITE_DEPLOY_ENABLED` is `true`, while `test-site.yml` always tests it (see [`docs/site.md`](docs/site.md)). Tests gate PRs, not deploys (ADR [0006](docs/adrs/0006-tests-gate-prs-not-deploys.md)). Never run `cf deploy`, `wrangler deploy` or a `--remote` command locally (see `.claude/rules/WORKERS.md`).

### Action pins

Every `uses:` in `.github/workflows/` and `.github/actions/` pins a third-party action to a full commit SHA with its release tag as a trailing comment: `uses: actions/checkout@<40-char sha> # v7.0.1`. Never pin a new step to a tag like `@v7` — a tag can be moved to different code, a SHA cannot. Copy the SHA and comment from an existing step for the same action. `.github/dependabot.yml` updates the SHA and the comment together once a month, in one grouped `ci:` PR, which bumps no release. `scripts/actions-pinned.test.mts` enforces the pin.

### Workflow lockfile

`.github/workflows/actions.lock` (ADR [0008](docs/adrs/0008-workflow-dependencies-are-locked-in-actions-lock.md)) records, for every workflow, each action it runs, including the actions those actions call, with the locked commit and the source repository's `owner_id` and `repo_id`. Actions runs the locked commit and rejects a repository that was renamed or recreated under the same name. It is machine-generated by the [`gh actions-lock`](https://github.com/github/gh-actions-lock) extension (`gh extension install github/gh-actions-lock`); never edit it by hand.

- **Regenerate after any `uses:` change** in a workflow or a composite action, and after adding a workflow: `npm run actions:lock`. Commit the lockfile with the change. Always go through the script: it passes `--no-narrow`, without which the tool rewrites a SHA pin to its tag and breaks the pin rule above, and `--ignore-local-actions`, without which it fails on `./` actions.
- **CI:** the `actions-lock` job in `test-scripts.yml` runs the same flags with `--verify` on every PR and every push to `main`, and fails when the lockfile is stale or a locked commit no longer verifies upstream. Run it locally with `npm run actions:lock:verify`. The job pins the extension to a release; bump it deliberately.
- **Composite actions stay `./`, and their dependencies go in a `lock-local-deps` job.** The tool never follows a `./` action, and a job fails at a `./` step whose remote actions have no entry in its workflow's lockfile. So each workflow that calls a composite action using remote actions ends with a never-run `lock-local-deps` job (`if: false`) whose steps `uses:` the same refs. When you change a remote `uses:` inside `.github/actions/`, or call one of those actions from another workflow, update that job in the same commit; `scripts/actions-lock-local-deps.test.mts` fails until they match. `npm run lint:workflows` ignores actionlint's constant-`if` message for it.
- **Check local action paths.** actionlint reads a local action's `action.yml` only to type-check the calling step's input names, and silently skips one it cannot read, so a typo'd `uses: ./.github/actions/...` path lints clean and fails only in CI. This prints `OK` for each local action a workflow calls, and `MISSING` for a bad path:
  ```bash
  for p in $(grep -rhoE 'uses: \./\.github/actions/[a-z-]+' .github/workflows/ | sed 's|uses: \./||' | sort -u); do
    [ -f "$p/action.yml" ] && echo "OK   $p" || echo "MISSING $p/action.yml"
  done
  ```
- **Never switch to `$/`.** `$/.github/actions/...` would let the tool follow the action, but the runner downloads the whole repository archive at the workflow commit to run it, and a large tree can exceed the runner's 2 GiB buffer, failing every such job in "Set up job". Keep local actions as `./`.
- **Dependabot** is documented to regenerate the lockfile in the same `ci:` PR as a version bump, and it bumps the `lock-local-deps` refs with the composite actions' because both live under its configured directories. If a `ci:` PR fails the `actions-lock` job or the guard test, check out its branch, fix it, run `npm run actions:lock`, and push.
- **Container images** (`services:`, `container:`) are not locked; the tool reports them as warnings.
- **Moved refs:** a moved tag or rewritten upstream history is an error. Review the upstream change, then `gh actions-lock --no-narrow --ignore-local-actions --relock` (or `--accept-moved` for rewritten history, never in automation).

### Workflow security audit (zizmor)

`npm run lint:workflows:security` runs [zizmor](https://docs.zizmor.sh/) over `.github/` at medium severity and above, and the `zizmor` job in `test-scripts.yml` runs the same audit on every PR and every push to `main`, failing on any unsuppressed finding (ADR [0007](docs/adrs/0007-least-privilege-workflows-and-zizmor.md)). zizmor is pinned twice, in that script and in the job's `version` input; a guard test fails when they differ, and Dependabot bumps neither.

- **Permissions:** every workflow sets `permissions: contents: read` at the top, and a job that needs more asks for it in its own `permissions:` block. Never grant `id-token: write` or write scopes at the workflow level.
- **Checkouts:** every `actions/checkout` sets `persist-credentials: false`, except a partial clone (`filter: blob:none`). A partial clone downloads old blobs on demand, which needs the token: the release gate's `git show <before>:package.json` would otherwise fail silently and miss a release commit. Those checkouts carry `# zizmor: ignore[artipacked]` on the `filter:` line.
- **Expressions in `run:`:** pass `${{ … }}` values that come from inputs or events through `env:`, never inline.
- **Suppressions** go inline as `# zizmor: ignore[<audit>]` with a reason in a nearby comment; repo-wide settings (the disabled `self-repository` audit, which suggests `$/` over `./`; see *Workflow lockfile* for why `$/` can't be used) are in `.github/zizmor.yml`.

### Release gate

Every Worker deploy workflow runs the `.github/actions/check-pending-release` composite action after checkout. Its rule, in order: (1) did the `version` **field** in the root `package.json` change in this push? → deploy (this is the release commit; checked first because `release-please.yml` runs concurrently on that same push, so the new tag may not exist yet); (2) else does `which-units.mts --pending --unit .` find bumping commits since the last release tag? → skip, and say so in the job summary; (3) else → deploy. A **missing tag fails the job** on purpose — neither deploying nor silently blocking. Gated checkouts therefore use `fetch-depth: 0` with `filter: blob:none`.

- **Override the gate manually:** dispatch the workflow with its `force` input set to `true` (`gh workflow run <workflow>.yml -f force=true`). Dispatch respects the gate by default; `force` is unavailable to automatic triggers.

## Notes

- Superpowers specs live in `docs/superpowers/specs/`. Plans live in `docs/superpowers/plans/` on the PR branch only and never reach `main` (ADR [0004](docs/adrs/0004-superpowers-plans-never-reach-main.md)).
- TypeScript only (ADR [0005](docs/adrs/0005-repository-code-is-typescript-only.md)).
