# Contributing to Slingshot

Thanks for helping. This file covers what a change needs before it merges. The architecture and commands are in [`CLAUDE.md`](CLAUDE.md), and the release process is in [`docs/build-code-release.md`](docs/build-code-release.md).

## Issue first

Open an issue before you start, and reference it in your branch name (`issue-123-short-slug`) and your commits. Branch from `main` and open the PR against `main`.

## Commits and pull requests

- Use [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/). The title is at most 50 characters, with no emoji.
- Body as bullets: short statements, lowercase first character, lines at most 72 characters.
- Link the issue in the footer: `related #123`, or `closes #123` only when the commit alone resolves it.
- Sign your commits.
- Merges are squash-only and the squash title comes from the PR title, so the PR title must be a valid Conventional Commit. It decides the version: `feat` is minor, `fix`, `perf` and `revert` are patch, `!` or `BREAKING CHANGE:` is major, and everything else bumps nothing. A change that alters behavior is `fix:` or `feat:`, never `refactor:`.

## Tests are required

Every change that adds or alters behavior ships with tests. Tests gate pull requests, not deploys. Run them before you push:

```bash
npm install
npm run typecheck          # workspace packages
npm test                   # workspace package tests
npm run typecheck:scripts  # scripts/**/*.mts
npm run test:scripts       # guard tests and tooling tests
npm run lint:workflows     # actionlint
npm run lint:workflows:security  # zizmor
```

The product site in `site/` is its own npm package with its own checks. See [`docs/site.md`](docs/site.md).

## Repo guards

`npm run test:scripts` runs the guard scripts in `scripts/`. Each guard fails the build on a specific mistake:

| Guard | Fails when |
| --- | --- |
| `actions-pinned.test.mts` | a third-party `uses:` is not pinned to a 40-character commit SHA with a version comment |
| `composite-action-metadata.test.mts` | a composite action in `.github/actions/` has no top-level `description`, or its description or an input or output description contains `${{` |
| `actions-lock-local-deps.test.mts` | a workflow's `lock-local-deps` job is missing or out of step with its composite actions |
| `zizmor-version.test.mts` | the zizmor version differs between `package.json` and the workflow |
| `typescript-only.mts` | a tracked `.js`, `.mjs`, `.cjs` or `.jsx` file is not on the allowlist |
| `settings-names.test.mts` | a repo variable or secret breaks the [naming rules](docs/ci-naming-conventions.md) or the registry |
| `worker-config.test.mts` | a Worker's `cloudflare.config.ts` holds an account id, a domain, a route, an id that is not `PLACEHOLDER_SET_BY_BOOTSTRAP` or a var value, turns on invocation logs, traces or a public URL, or lists cron triggers that differ from the `CRON_*` constants |
| `which-units.mts` | the release config points at a path that does not exist (`--check-paths`) |
| `release-title-pattern.test.mts` | the release PR title pattern cannot round-trip through release-please's parser |
| `package-tests-coverage.test.mts` | a workspace package is missing from the package tests workflow |
| `site-scans.test.mts` | a scan of the product site does not run monthly or after a deploy, fails a run on its findings, or reads only a sample of the pages with afdocs |
| `site-workflows.test.mts` | a job in a `site-*.yml` workflow does not wait for `CI_SITE_DEPLOY_ENABLED`, a new `site-*.yml` is not covered, a job in any workflow other than the site's `deploy` has `pages: write`, or a site path filter misses a file the site depends on |

After changing any `uses:` line or adding a workflow, run `npm run actions:lock` and commit the lockfile. See `CLAUDE.md` for the action pin and lockfile rules.

## Code and docs conventions

- Repo code is TypeScript only. Tooling is `.mts` run with `node scripts/foo.mts`, with erasable syntax only and `strict: true`.
- Never commit instance values: account ids, zones, routes, hostnames, or real D1 and KV ids. The `cloudflare.config.ts` files read them from the environment.
- Markdown ordered lists number every item `1.`, and prose paragraphs are one line each, with no hard wrapping.
- Record an architecturally significant decision as an ADR in `docs/adrs/`.

## Security issues

Do not open a public issue for a vulnerability. See [`SECURITY.md`](SECURITY.md).
