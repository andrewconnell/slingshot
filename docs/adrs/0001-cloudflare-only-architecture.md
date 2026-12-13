---
number: "0001"
title: Cloudflare-only architecture, two Workers, D1 source of truth, KV read-through cache
status: Accepted
approval_date: 2026-12-12
---

# Cloudflare-only architecture: two Workers, D1 source of truth, KV read-through cache

## Context

### Problem

Slingshot replaces a hosted shortlink service with one the owner operates. Redirects must be at least as fast as the hosted service, an admin deploy must never be able to break them, and the whole thing must run for anyone with a Cloudflare account. The project fails if it needs anything outside Cloudflare to run.

### Current State

- A new repo. The design is in `docs/superpowers/specs/issue-1066-20261212-slingshot-shortlinks-design.md`; this ADR records its core architectural choice.
- The admin side needs an OAuth server, an MCP server (the Agents SDK's stateless handler, with no Durable Object; see ADR [0019](0019-the-mcp-server-is-a-stateless-agents-sdk-handler.md)), a REST API with OpenAPI, and crons. The redirect side needs only a fast lookup and an event write.

### Goals

1. Redirects are as fast as possible and isolated from admin deploys.
1. Everything runs on one Cloudflare account, on the Workers Paid plan.
1. A stranger can deploy it from the README.

### Constraints & Considerations

- A Worker can serve only zones in its own Cloudflare account, and D1 and KV cannot be shared across accounts.
- KV is eventually consistent: an edit can take about a minute to reach every location.
- KV's free tier allows 1,000 writes a day, so unknown slugs must never be written to it.
- No IP addresses or other personal data are stored for clicks.

### Options Considered

**Option 1: two Workers, D1 as source of truth, KV as a read-through cache.**

- Summary: a redirect Worker serves the shortlink domains; an admin Worker serves the admin host.
- Pros: redirects are as fast as KV allows and isolated from admin deploys; the redirect bundle carries no auth code.
- Cons: two deploys.

**Option 2: one Worker for both sides.**

- Summary: one resource serving redirects and admin.
- Pros: one fewer resource.
- Cons: the redirect path carries the whole admin bundle (OAuth, MCP, OpenAPI), starts slower, and is redeployed by every admin change.

**Option 3: two Workers, D1 only with read replicas, no KV.**

- Summary: simpler storage.
- Pros: one datastore.
- Cons: slower than KV, which is built for hot key lookups, and it leans on newer D1 read replication.

**Option 4: Durable Objects as the link store.**

- Summary: strongly consistent link records.
- Pros: consistency.
- Cons: every redirect travels to the one location its object lives in.

**Option 5: Cloudflare Containers for the admin side.**

- Summary: a container runtime for the admin service.
- Pros: familiar, and cheap.
- Cons: containers cannot bind D1, KV or Analytics Engine directly, cold starts are 1 to 3 seconds, they add an image registry and a Dockerfile, and they force self-hosters onto the paid plan. Nothing in scope needs a full runtime.

**Option 6: Azure for telemetry and storage.**

- Summary: use Azure for analytics and data.
- Pros: familiar to the author.
- Cons: requiring Cloudflare plus Azure is a much heavier setup for anyone else, and edge-native analytics is cheaper. Azure remains an OpenTelemetry export destination only.

## Decision

| Item | Description |
| --- | --- |
| Chosen Solution | Option 1 |
| Rationale | Fastest redirect path, isolated from admin deploys, and Cloudflare-only. KV as a disposable cache keeps most of the simplicity of D1 alone. |
| Rejected Alternatives | Options 2 to 6, for the reasons above |
| Key Assumptions | The Workers Paid plan in production; domains live in the same Cloudflare account as the Workers |
| Implementation Outline | `packages/redirect`, `packages/admin`, `packages/core` (shared types, validation, slug rules, D1 queries, KV record shape) and `packages/cli` |
| Approval | 2026-12-12 |

The rules:

- **D1 is the source of truth** for everything.
- **KV is a disposable cache** keyed by domain and slug. Emptying it breaks nothing. The redirect Worker reads D1 on a miss and writes the record to KV with a 14-day expiry without delaying the response. The admin Worker writes the record on create and edit and deletes it on delete.
- **Unknown slugs are never written to KV.** Not-found results are cached for a few minutes in the per-location Cache API instead.
- **Analytics Engine** receives one event per click and per not-found request, and nightly D1 roll-ups are the long-term store.
- **The redirect Worker contains no auth code.** Adding a domain writes its D1 row only; attaching the hostname to the Worker is an operator step with the operator's own Cloudflare token, so the internet-facing admin Worker never holds a token that can edit Workers and zones.
- **No containers, no Azure runtime dependency.** Azure is only an OpenTelemetry destination.

## Consequences

Positive Impacts:

- Redirect latency and availability do not depend on admin deploys.
- The admin side can use the full Hono, OAuth and Agents SDK stack without taxing redirects.
- Self-hosting needs one Cloudflare account and nothing else.

Trade-Offs:

- Two Workers to deploy and version together (ADR [0002](0002-one-release-unit-for-the-product.md)).
- Edits can take about a minute to reach every location.

Risks & Mitigations:

- A scanner hammering unknown slugs would reach D1 → not-found results are cached in the Cache API for a few minutes, and unknown slugs never touch KV.
- Creating a link could be blocked by a cached not-found → the cache window is short and bounded.

Follow-Up Actions:

- Build the packages and Workers in the follow-up issues listed in the design.

## References

- Design: `docs/superpowers/specs/issue-1066-20261212-slingshot-shortlinks-design.md`
- Related ADRs: [0002](0002-one-release-unit-for-the-product.md), [0009](0009-naming-conventions.md)
