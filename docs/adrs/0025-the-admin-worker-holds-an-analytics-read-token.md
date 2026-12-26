---
number: "0025"
title: The admin Worker holds one Cloudflare API token, limited to Account Analytics Read
status: Accepted
approval_date: 2026-12-16
---

# The admin Worker holds one Cloudflare API token, limited to Account Analytics Read

## Context

### Problem

The nightly roll-up (issue [#9](https://github.com/andrewconnell/slingshot/issues/9), ADR [0026](0026-the-nightly-roll-up-replaces-each-day-from-analytics-engine.md)) must read the redirect Worker's click and not-found events back from Analytics Engine and write daily counts to D1. A Worker's Analytics Engine binding can only write data points. The only way to read them is the Analytics Engine SQL API (`POST /accounts/<account id>/analytics_engine/sql`), which takes a Cloudflare API token as a bearer token. The design spec and `.claude/rules/WORKERS.md` said the admin Worker never holds a Cloudflare API token.

### Current State

- The admin Worker is an internet-facing OAuth server (ADR [0013](0013-admin-sign-in-is-an-oauth-server-with-an-allow-list.md)). The spec's reason for the rule: "An internet-facing OAuth server should not hold a token that can edit Workers and zones." ADR [0001](0001-cloudflare-only-architecture.md) keeps hostname attachment an operator step for the same reason.
- `CLOUDFLARE_API_TOKEN` exists only as a GitHub secret that Wrangler reads in the deploy workflows. `test/bindings.test.ts` asserted that the admin Worker had no binding named like a token or the account id.
- Every instance value reaches a Worker only through its deploy workflow: short values with `wrangler deploy --var`, secrets with `--secrets-file` (`.claude/rules/WORKERS.md`).

### Goals

1. The roll-up can read the events back.
1. Nothing the admin Worker holds can change a Worker, a zone, DNS or any other Cloudflare setting.
1. No new deployable, workflow or hot-path write.

### Constraints & Considerations

- Security: a token's scope is the whole risk if the Worker is compromised. Account Analytics Read is a read-only permission on one account.
- Technology: the Analytics Engine SQL API takes a bearer token with `Account | Account Analytics | Read` and answers `{ meta, data, rows }` in its default JSON format.
- Operational: the token is one more secret to create and rotate.

### Options Considered

**Option 1: one Account Analytics Read token on the admin Worker (chosen).**

- Summary: the admin Worker gets a token limited to Account Analytics Read and the account id, and the roll-up runs in its `scheduled` handler.
- Pros: no new Worker or workflow; the token can change nothing.
- Cons: a compromise exposes read access to the account's analytics, across all its zones.

**Option 2: a third "jobs" Worker.**

- Summary: a separate Worker, with no public route, runs the roll-up and holds the token.
- Pros: the internet-facing Worker holds no token at all.
- Cons: another deployable, `wrangler.toml`, deploy workflow, release-gate path and D1 binding for one read-only token.

**Option 3: count clicks in D1 from the redirect Worker.**

- Summary: the redirect Worker increments `click_daily` itself, and Analytics Engine is never read back.
- Pros: no token anywhere.
- Cons: a D1 write on every click, on the hot path; breakdowns and not-found rows multiply the writes.

**Option 4: no roll-up.**

- Summary: leave edge clicks unrecorded in D1.
- Pros: nothing to hold.
- Cons: fails the issue's acceptance criteria; stats and reports would show no edge clicks.

## Decision

| Item | Description |
| --- | --- |
| Chosen Solution | Option 1 |
| Rationale | The rule's purpose is that the admin Worker holds nothing that can edit Workers and zones. A read-only analytics token keeps that purpose at the cost of one secret, where Option 2 costs a whole deployable and Option 3 a hot-path write |
| Rejected Alternatives | Option 2 (a deployable and workflow for one token); Option 3 (D1 write per click); Option 4 (fails the acceptance criteria) |
| Key Assumptions | Account Analytics Read grants no write to any resource. The SQL API stays the only way to read Analytics Engine data |
| Implementation Outline | `packages/admin/src/rollup/analytics.ts` (`queryAnalytics`, `AnalyticsError`); `CLOUDFLARE_WORKER_ADMIN_ANALYTICS_TOKEN` in the admin `wrangler.toml` `[secrets] required` list and the deploy's `--secrets-file`; `CLOUDFLARE_ACCOUNT_ID` as an empty `[vars]` default, set with `--var` in `deploy-slingshot-admin.yml`; `test/bindings.test.ts` asserts these two are the only token or account bindings |
| Approval | Pending |

This narrows the spec's call "the admin Worker never holds a Cloudflare API token" to tokens that can change anything. The rules:

- **One token, one permission.** The admin Worker's only Cloudflare API token is `CLOUDFLARE_WORKER_ADMIN_ANALYTICS_TOKEN`: a custom token with `Account | Account Analytics | Read`, scoped to the instance account. It never gets a token that can change anything. `CLOUDFLARE_API_TOKEN` stays a GitHub secret that only Wrangler reads in the deploy workflows.
- **Instance settings.** `CLOUDFLARE_WORKER_ADMIN_ANALYTICS_TOKEN` is a required GitHub secret. The deploy's settings check fails when it is empty, the deploy writes it into the `--secrets-file` from `env`, and the admin `wrangler.toml` lists it under `[secrets] required`, which also types it in `worker-configuration.d.ts`. The existing secret `CLOUDFLARE_ACCOUNT_ID` also reaches the admin Worker as `--var CLOUDFLARE_ACCOUNT_ID` (the same name, R5 in `docs/ci-naming-conventions.md`). It is 32 characters, so the step's existing `::add-mask::` covers it and no 37-character prefix mask is needed.
- **The client.** `queryAnalytics` sends `POST https://api.cloudflare.com/client/v4/accounts/<account id>/analytics_engine/sql` with the SQL text as the body and `authorization: Bearer <token>`, and reads `data` from the JSON answer. The token is trimmed first, because a pasted secret can carry a trailing newline. An account id that is not 32 lowercase hex characters, or an empty token, fails as `not_configured` before any request. The whole request and body read time out after 30 s (`ANALYTICS_TIMEOUT_MS`).
- **Failures carry a code only.** Every failure is an `AnalyticsError` with a code (`not_configured`, `network`, `timeout`, `status`, `malformed`) and, for a non-2xx answer, the status. The thrown error never carries the URL, the account id, the SQL, the token or the original error, and has no `cause`, because a fetch error's message can carry the URL.

## Consequences

Positive Impacts:

- The roll-up reads events with no new Worker, workflow or hot-path write.
- Nothing the admin Worker holds can edit a Worker, a zone or DNS.
- `test/bindings.test.ts` fails when any other binding named like a token, an API key or the account id is added.

Trade-Offs:

- One more required secret for every instance, created by hand in the dashboard.
- The rule in `.claude/rules/WORKERS.md`, the admin README and the spec's wording now differ: the first two say "no token that can change anything", and this ADR records why.

Risks & Mitigations:

- A compromise of the admin Worker exposes read access to the account's analytics, across all its zones → the token is limited to one account and Account Analytics Read, is never logged or put in an error, and is rotated by updating the GitHub secret and redeploying.
- Someone widens the token's permissions in the dashboard → the README's deploy steps name the single permission; the Worker cannot detect it, so review the token when rotating it.
- The account id reaches a log through Wrangler's bindings table → it is masked in the deploy step like the other `--var` values.

Follow-Up Actions:

- None.

## References

- Issue: [#9](https://github.com/andrewconnell/slingshot/issues/9)
- PR: [#29](https://github.com/andrewconnell/slingshot/pull/29)
- Design: `docs/superpowers/specs/issue-1066-20261212-slingshot-shortlinks-design.md` (sections "Domains", "Crons", "Deployment and instance configuration")
- Code: `packages/admin/src/rollup/analytics.ts`, `packages/admin/wrangler.toml`, `.github/workflows/deploy-slingshot-admin.yml`, `packages/admin/test/bindings.test.ts`
- Related ADRs: [0001](0001-cloudflare-only-architecture.md), [0013](0013-admin-sign-in-is-an-oauth-server-with-an-allow-list.md), [0026](0026-the-nightly-roll-up-replaces-each-day-from-analytics-engine.md)
