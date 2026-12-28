---
number: "0032"
title: Workers are built and deployed with the Cloudflare CLI
status: Accepted
approval_date: 2026-12-27
---

# Workers are built and deployed with the Cloudflare CLI

## Context

### Problem

Cloudflare now recommends `cf`, the Cloudflare CLI, as the default for new and existing projects. The setup guide already used it, while the deploys, the generated types and the tests used Wrangler, so the repo depended on two CLIs.

### Current State

- Each Worker had a `wrangler.toml` with placeholders. Three scripts rewrote that file in the deploy workflow: one for the ids, one for the logs destination and one for the vars.
- Wrangler has no announced end date.
- `cf` 1.0 shipped on 2026-12-08.

### Goals

1. one Cloudflare CLI in the repo
1. no instance value in the public repo or the public deploy log
1. the same deployed Worker: bindings, crons, Custom Domains, secrets and migration history

### Constraints & Considerations

- `cf deploy` has no `--var` option.
- `cf` is configured in TypeScript, so a config can read the environment.
- `cf d1 migrations apply` takes a database id and a directory, not a binding.

### Options Considered

**Option 1: stay on Wrangler until it has an end date**

- Pros: no work now, a mature tool
- Cons: two CLIs, and the same move later

**Option 2: `cf`, with scripts that rewrite the config file**

- Pros: closest to the old flow
- Cons: rewriting TypeScript with text edits is fragile

**Option 3: `cf`, with a config that reads the environment**

- Pros: no file is rewritten, and the guards evaluate the real config instead of parsing text
- Cons: an unset value silently becomes a placeholder unless something checks it

## Decision

| Item | Description |
| --- | --- |
| Chosen Solution | 3 |
| Rationale | One CLI, no file rewriting, and guards that test the evaluated config |
| Rejected Alternatives | 1 only delays the move; 2 edits code with text replacement |
| Key Assumptions | `cf` keeps using the `d1_migrations` table and leaves undeclared Custom Domains alone |
| Implementation Outline | see below |
| Approval | 2026-12-27 |

- `scripts/instance-values.mts` lists the values each Worker reads, with a pattern for each. The configs read them only through it.
- The deploy's build step runs `scripts/check-instance-values.mts`, which fails on a missing or malformed value and masks every value, then `cf build`. Both share one step, so both see the same environment.
- The deploy step runs `cf deploy --prebuilt --provision=false --force`. It uploads the build, never creates a missing resource, and replaces a Worker that was last changed outside the workflow, as Wrangler did.
- Both Workers are bundled by Vite through `@cloudflare/vite-plugin`, so the repo does not install Wrangler.
- The binding types are generated into the gitignored `.cloudflare/types/` and no longer committed.
- Earlier ADRs that name `wrangler.toml` describe the settings now in `cloudflare.config.ts`.

## Consequences

Positive Impacts:

- One CLI for setup, types, builds and deploys.
- `scripts/worker-config.test.mts` checks the config that `cf` loads, with and without values.

Trade-Offs:

- `cf` is weeks old, and breaking changes are more likely than with Wrangler.
- The bundler changed from esbuild to Vite, so the bundle differs although the source does not.
- `cf` needs Node 22.19 or later on the 22 line, so the root and the CLI package require it too.

Risks & Mitigations:

- A value is missing at build time, and a placeholder is deployed → the check fails the step first, and `scripts/deploy-admin-workflow.test.mts` requires the admin build step to pass every listed value.
- `cf d1 migrations apply` reports success for a wrong directory → the same test resolves the `--dir` and requires migrations in it.
- A `cf` release breaks the deploy → the lockfile pins the version, and reverting the PR restores Wrangler. Both tools record migrations in the same table.

Follow-Up Actions:

- After the first deploy, confirm that the log shows masked values, no migration to apply, and that the attached hostnames still answer.

## References

- Issue: [#57](https://github.com/andrewconnell/slingshot/issues/57)
- Related ADRs: [0001](0001-cloudflare-only-architecture.md), [0003](0003-release-gated-deploys.md), [0011](0011-shortlink-hostnames-are-custom-domains-outside-wrangler-config.md), [0012](0012-no-invocation-logs-on-either-worker.md), [0025](0025-the-admin-worker-holds-an-analytics-read-token.md)
