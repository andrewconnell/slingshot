---
number: "0018"
title: The CLI ships as an esbuild bundle published by OIDC on release events only
status: Accepted
approval_date: 2026-12-13
---

# The CLI ships as an esbuild bundle published by OIDC on release events only

## Context

### Problem

`@andrewconnell/slingshot-cli` must install and run from npm, and it needs the slug rules in `core`, which is private and ships as TypeScript source. Publishing is also the one step in this repo that distributes code to other people, so what can trigger it and what can reach its credential matter more than convenience.

### Current State

- `core` is not published. Node refuses to strip types under `node_modules`, so a package that imports `core` as source cannot load.
- Releases come from release-please as `slingshot@x.y.z` (ADR [0002](0002-one-release-unit-for-the-product.md)); the root `package.json` carries the version.
- Workflows follow least privilege per job (ADR [0007](0007-least-privilege-workflows-and-zizmor.md)) and tests gate PRs, not releases (ADR [0006](0006-tests-gate-prs-not-deploys.md)).
- ADR [0009](0009-naming-conventions.md) names deploy workflows `deploy-slingshot-<name>.yml` and has no name for a publish workflow.

### Goals

1. Publish the CLI with no runtime dependencies and no long-lived npm token.
1. Publish only for a real release whose tag is on `main`.
1. Run no dependency install script where the OIDC token can be minted. The build itself (esbuild in `prepack`) still runs in the publish job, an accepted residual until the open build/publish split is decided.

### Constraints & Considerations

- Security: a stolen npm token publishes under the package's name.
- Technology: npm trusted publishing needs npm 11.5.1 or later and a configured trusted publisher.
- Operational: a new trusted publisher configuration must complete a publish within 2 days, so the package may have to exist first.

### Options Considered

**Option 1: bundle with esbuild into one file; publish by trusted publishing (OIDC) on release events only (chosen).**

- Summary: esbuild inlines `core` into `dist/slingshot.mjs`. A workflow on `release: published` exchanges a short-lived OIDC token for a publish credential.
- Pros: no `core` package to publish; no dependencies for the user to install; no npm token to leak; provenance comes from npm.
- Cons: the bundle step runs during publish; the trusted publisher needs one-time setup on `npmjs.com`.

**Option 2: compile with `tsc` to `dist/` and publish `core` as a second package.**

- Summary: ship `core` to npm and depend on it.
- Pros: no bundler.
- Cons: a second public package and its versioning, for code only this repo uses.

**Option 3: publish with an npm automation token in a repository secret.**

- Summary: `NODE_AUTH_TOKEN` from a secret.
- Pros: works on the first publish.
- Cons: a long-lived credential that anything in the job can read.

## Decision

| Item | Description |
| --- | --- |
| Chosen Solution | Option 1 |
| Rationale | One self-contained file and a credential that exists only during a release job |
| Rejected Alternatives | Option 2 (a second public package for private code); Option 3 (a long-lived token) |
| Key Assumptions | npm trusted publishing is configured for repository `andrewconnell/slingshot` and workflow `publish-slingshot-cli.yml`. The deny rules in `.claude/settings.json` are a guard against an agent publishing by accident, not a guarantee. Trusted publishing, with no token, is the control |
| Implementation Outline | `packages/cli/build.mts`, `.github/workflows/publish-slingshot-cli.yml`, `docs/build-code-release.md` section 4 |
| Approval | 2026-12-13 |

The rules:

- **Bundle.** `packages/cli/build.mts` bundles `src/bin.ts` and the `core` modules it imports into `dist/slingshot.mjs` (ESM, Node 22 target, `#!/usr/bin/env node`). `core` and `esbuild` are `devDependencies`, so the package has no runtime `dependencies`. `tsc` stays `--noEmit`. The CLI imports `core` only through its subpath exports.
- **Release events only.** The workflow runs on `release: published`, only for a `slingshot@` tag, and only when the variable `CI_NPM_PUBLISH_ENABLED` is `true` (unset on forks). It never runs on a push or a manual dispatch.
- **Trusted publishing.** `id-token: write` is on the one publish job; the top level is `contents: read`. No npm token secret exists. npm generates provenance for a public repository and package. A step fails unless npm is 11.5.1 or later.
- **Tag on main.** The job fails unless the tag's commit is an ancestor of `origin/main`, so a release cut from another branch never publishes.
- **No install scripts.** Dependencies install with `npm ci --ignore-scripts`, and `setup-node` runs with `package-manager-cache: false`. No dependency's install script runs while the job can mint the OIDC token, and no cache a PR wrote is restored. `prepack` still runs esbuild during the publish step, which is accepted.
- **Version stamp.** The tag's version must equal the root `package.json` version at the tag; the job writes it into `packages/cli/package.json` with `jq`, so the repo copy stays `0.0.0` and release-please config is untouched.
- **Naming.** A publish workflow is `publish-slingshot-<name>.yml`, the counterpart of `deploy-slingshot-<name>.yml` in ADR 0009, which has no publish name.

## Consequences

Positive Impacts:

- No npm token exists to steal, and every published version has provenance.
- The package installs with no dependencies.
- A publish needs a real release on `main`.

Trade-Offs:

- The bundle is built during `prepack`, inside the job that can mint the token.
- Tests do not run in the job (ADR 0006).
- The trusted publisher must be configured on `npmjs.com` before the first release.

Risks & Mitigations:

- Build code, meaning esbuild and the CLI sources, runs where the OIDC token can be minted → dependencies install with `--ignore-scripts`; the open follow-up below separates build and publish.
- An agent or script runs a publish locally → deny rules in `.claude/settings.json` guard it, and trusted publishing with "disallow tokens" is the real control.

Follow-Up Actions:

- Open for Andrew: how the first version reaches npm under trusted publishing, because the configuration is created from the package's settings page and must complete a publish within 2 days.
- Open for Andrew: a GitHub environment on the publish job, limited to `slingshot@*` tags.
- Open for Andrew: optionally split build and publish into separate jobs, so no build code runs where the OIDC token can be minted.
- After the first publish, set the package to "Require two-factor authentication and disallow tokens".

## References

- Issue: [#5](https://github.com/andrewconnell/slingshot/issues/5)
- PR: [#21](https://github.com/andrewconnell/slingshot/pull/21)
- Code: `packages/cli/build.mts`, `.github/workflows/publish-slingshot-cli.yml`
- Related ADRs: [0002](0002-one-release-unit-for-the-product.md), [0006](0006-tests-gate-prs-not-deploys.md), [0007](0007-least-privilege-workflows-and-zizmor.md), [0009](0009-naming-conventions.md)
