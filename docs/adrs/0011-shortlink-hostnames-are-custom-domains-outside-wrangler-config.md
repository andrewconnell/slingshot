---
number: "0011"
title: Shortlink hostnames are Workers Custom Domains attached outside Wrangler config
status: Proposed
approval_date:
---

# Shortlink hostnames are Workers Custom Domains attached outside Wrangler config

## Context

### Problem

The redirect Worker must answer on every shortlink domain an operator adds, and the repository is public, so no hostname, zone or route can live in `wrangler.toml`. The hostnames are data (the `domain` table in D1), added and removed at runtime, not deploy-time configuration.

### Current State

- `wrangler.toml` holds placeholders only, and `scripts/no-committed-ids.mts` rejects a route, `zone_name` or real id.
- The Worker serves any hostname with a `domain` row and answers a plain `404` for others.
- The deploy token should not need zone permissions.

### Goals

1. Adding a domain is a runtime operation by the operator, not a code change or a deploy.
1. Deploying the Worker never detaches or rewrites an attached hostname.
1. No instance hostname appears in the repository.

### Constraints & Considerations

- A Wrangler deploy that declares `routes` manages them and can remove routes it does not list.
- Custom Domains require the zone to be in the same Cloudflare account.

### Options Considered

**Option 1: attach each hostname as a Workers Custom Domain through the API, outside Wrangler config (chosen).**

- Summary: the CLI (issue #5) attaches each hostname with the operator's token. The deploy declares no `route` or `routes` and keeps `workers_dev = false`.
- Pros: no hostnames in the repo; the deploy token needs no zone permissions; domains are runtime data.
- Cons: attachment is not visible in config; relies on a deploy leaving API-attached domains alone.

**Option 2: declare `routes` in `wrangler.toml`, filled at deploy from variables.**

- Summary: CI substitutes hostnames into the config.
- Pros: attachment is declared and reproducible.
- Cons: a hostname change is a deploy; the deploy token needs zone permissions; instance values flow through CI.

**Option 3: attach by hand in the dashboard.**

- Summary: the operator adds each domain in the Cloudflare dashboard.
- Pros: nothing to build.
- Cons: not scriptable, not part of cutover verification.

## Decision

| Item | Description |
| --- | --- |
| Chosen Solution | Option 1 |
| Rationale | Hostnames are runtime data, the repo is public, and the deploy token stays small |
| Rejected Alternatives | Option 2 (puts instance values in CI and ties domains to deploys); Option 3 (not automatable) |
| Key Assumptions | A deploy with no `routes` in its config leaves Custom Domains attached through the API alone, as Cloudflare documents for routes managed outside Wrangler |
| Implementation Outline | No `route`, `routes` or `zone_name` in either `wrangler.toml`; the CLI (issue #5) attaches hostnames; detaching is a dashboard step (ADR 0017); the Worker answers by `domain` row |
| Approval | Pending |

The assumption was verified on 2026-12-27 at the first cutover (issue #10). After the CLI attached the hostname, a redeploy of the redirect Worker through its deploy workflow left the Custom Domain attached: the Cloudflare API still listed it on the Worker, its links still redirected, and `verify --discovery` still passed.

## Consequences

Positive Impacts:

- No hostname, zone or route in the repository.
- The deploy token needs no zone permissions.

Trade-Offs:

- The set of attached hostnames lives in Cloudflare, not in the repo.

Risks & Mitigations:

- A deploy detaches an API-attached domain → verified not to happen at the first cutover (issue #10); if a later Cloudflare change makes it happen, declare the domains through deploy-time variables (Option 2).

Follow-Up Actions:

- ~~Verify the assumption at the first cutover in issue #5.~~ Done in issue #10.

## Amendments

- 2026-12-27, issue [#57](https://github.com/andrewconnell/slingshot/issues/57): the decision is unchanged. The Workers are now configured in `cloudflare.config.ts` instead of `wrangler.toml` (ADR [0032](0032-workers-are-built-and-deployed-with-the-cloudflare-cli.md)). "No routes in the Wrangler config" now reads "no `domains` and no `fetch` trigger", and `cf deploy` touches Custom Domains only when the config declares some.

## References

- Issue: #2
- Related ADRs: [0001](0001-cloudflare-only-architecture.md), [0007](0007-least-privilege-workflows-and-zizmor.md)
