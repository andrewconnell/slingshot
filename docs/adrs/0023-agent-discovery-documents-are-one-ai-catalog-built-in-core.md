---
number: "0023"
title: Agent discovery documents are one AI Catalog built in core
status: Accepted
approval_date: 2026-12-16
---

# Agent discovery documents are one AI Catalog built in core

## Context

### Problem

An agent that knows only the admin host, or only a shortlink domain, should find Slingshot's REST API and MCP server on its own. The design asks both Workers to serve `/.well-known/ai-catalog.json`, an ARD capability manifest, beside the RFC 9727 `api-catalog` they already serve (issue [#8](https://github.com/andrewconnell/slingshot/issues/8)). The formats are young: AI Catalog and ARD are drafts that renamed paths, media types and fields within months of each other, and the checkers in use (Chrome Lighthouse's ARD audit, `andrewconnell.com`'s validator) each read a different subset.

### Current State

- Core's `discovery.ts` builds the `api-catalog` linkset from the admin hostname (`apiCatalog`), and both Workers serve it, so the two answers agree byte for byte.
- The admin Worker serves its discovery documents with CORS `*` (`GET, HEAD, OPTIONS`) and `Cache-Control: public, max-age=300`. The redirect Worker answers `/.well-known/*` before any slug lookup, with `no-store`, `access-control-allow-origin: *` and no event, and answers `404` while `CLOUDFLARE_WORKER_ADMIN_HOSTNAME` is not a hostname.
- The admin host serves the MCP server card (`/.well-known/mcp/server-card.json`) and the OpenAPI description (`/openapi.json`). Nothing else agent-facing exists.

### Goals

1. One catalog document that every host answers, naming only things that exist.
1. Readable by the checkers in use today and by an ARD consumer.
1. No new binding, var or secret on either Worker.

### Constraints & Considerations

- Specs verified 2026-12-14: AI Catalog v0.9 release candidate (`ai-catalog.io/spec`: required `specVersion` and `entries`, entry `identifier`, `type`, exactly one of `url` or `data`, served at `/.well-known/ai-catalog.json`); ARD v0.91 "Proposal" (2026-08-26, primary path `/.well-known/ard.json`, `ai-catalog.json` its predecessor, entries need `identifier` `urn:air:<publisher>:<name>[:<kind>]`, `displayName`, `type`, one of `url` or `data`, and SHOULD carry 2 to 5 `representativeQueries`) and `draft-bu-dawn-ard-discovery-00` (2026-10-30); Lighthouse's ARD audit checks `ard.json` first and falls back to `ai-catalog.json` with a warning.
- The catalog is a claim about capability, so every entry must point at a document that answers today.
- The publisher of both entries is the admin host, whichever host answers.

### Options Considered

**Option 1: a catalog per host.**

- Summary: each shortlink domain serves a catalog built around its own hostname, with its own identifiers.
- Pros: each host describes itself.
- Cons: the same MCP server and API get a different identifier on every host, so an agent sees six services where there is one; the publisher in the URN would be a host that publishes nothing.

**Option 2: a nested-catalog pointer on the shortlink domains.**

- Summary: a shortlink domain's catalog holds one entry of type `application/ai-catalog+json` that points at the admin host's catalog.
- Pros: one source document; small shortlink catalogs.
- Cons: older checkers require `representativeQueries` on every entry and do not follow nesting, so a shortlink domain would fail them.

**Option 3: one document from core on every host (chosen).**

- Summary: core's `aiCatalog(adminHostname)` builds the document; the admin Worker serves it for its own hostname and the redirect Worker for `CLOUDFLARE_WORKER_ADMIN_HOSTNAME`, at `ai-catalog.json` and `ard.json`.
- Pros: every host answers the same bytes, like `api-catalog`; identifiers name the real publisher; every checker reads a flat document.
- Cons: a shortlink domain's catalog says nothing specific to that domain.

## Decision

| Item | Description |
| --- | --- |
| Chosen Solution | Option 3 |
| Rationale | One document, built in one place, keeps the identifiers stable and the hosts in agreement, and a flat catalog passes every checker in use |
| Rejected Alternatives | Option 1 (one service under six identities); Option 2 (fails checkers that do not follow nesting) |
| Key Assumptions | AI Catalog v0.9 and ARD v0.91 keep the fields used here; consumers parse `application/json` |
| Implementation Outline | `packages/core/src/discovery.ts` (`aiCatalog`, `AI_CATALOG_PATHS`, `AI_CATALOG_SPEC_VERSION`); `registerDiscoveryRoutes` in `packages/admin/src/web/app.ts`; `wellKnown` in `packages/redirect/src/index.ts` |
| Approval | Pending |

The rules:

- **Format: AI Catalog v0.9, ARD-compatible.** `specVersion: "0.9"`, `host: { displayName: "Slingshot", identifier: <admin hostname>, documentationUrl }`, and two entries, each with `identifier`, `displayName`, `description`, `type`, `url` and three `representativeQueries`. `representativeQueries` is ARD's field and an optional extra in AI Catalog.
- **Two entries, both real.** The MCP server card (`application/mcp-server-card+json`, `https://<admin>/.well-known/mcp/server-card.json`) and the OpenAPI description (`application/vnd.oai.openapi+json`, `https://<admin>/openapi.json`, the same type as `api-catalog`). Nothing is listed that does not exist.
- **Identifiers.** `urn:air:<admin hostname>:slingshot:mcp` and `urn:air:<admin hostname>:slingshot:api`. They satisfy all three URN forms in circulation: AI Catalog's `urn:air:{publisher}:{name}[:{kind}]`, ARD v0.91's, and the older `urn:air:<fqdn>:<namespace>:<name>` that `andrewconnell.com`'s validator enforces.
- **Same document on every host.** The admin host serves `aiCatalog(<its hostname>)`; every hostname the redirect Worker answers serves `aiCatalog(CLOUDFLARE_WORKER_ADMIN_HOSTNAME)`. Identifiers and `host` never change with the hostname that answers.
- **Two paths, one body.** `/.well-known/ai-catalog.json` (the design's path, the one the `_catalog` DNS record names, `AI_CATALOG_PATHS[0]`) and `/.well-known/ard.json` (ARD's primary path, which ARD consumers MUST fetch and Lighthouse checks first).
- **Path matching.** The admin Worker routes the two paths with its strict Hono router, so a trailing slash is `404` there, as for `api-catalog`. The redirect Worker matches after core's `parsePath`, like `api-catalog`: a trailing slash is accepted and the name is percent-decoded, so `/.well-known/ai-catalog%2Ejson` also serves the catalog. `/.well-known/ai-catalog.json/x` is `404` on both.
- **`Content-Type: application/json`** on both paths and both Workers (the redirect Worker adds `; charset=utf-8`). `application/ai-catalog+json` and `application/ard+json` are SHOULDs in young drafts; plain JSON is what every checker in use parses.
- **Caching and CORS follow each Worker's discovery documents.** Admin: `public, max-age=300`, CORS `*` for `GET, HEAD, OPTIONS`. Redirect: `no-store`, `access-control-allow-origin: *`, no event, and `404` while `CLOUDFLARE_WORKER_ADMIN_HOSTNAME` is empty or not a hostname.
- **Spec deviation.** The design says the redirect Worker answers `ai-catalog.json` and that any other `/.well-known/*` path is a `404`. `ard.json` is added on both Workers: the same document under ARD's primary path, no new capability.

## Consequences

Positive Impacts:

- An agent that knows any Slingshot hostname finds the MCP server and the REST API from one well-known GET.
- The admin Worker and the redirect Worker share one catalog builder, so their catalogs cannot drift. The CLI does not use the builder: its document check shares only the path constants and `agentRecords` with the Workers, and checks that every catalog entry is on the admin host.
- Lighthouse finds `ard.json` without its fallback warning, and `ai-catalog.json` keeps the design's path and the DNS record's target.

Trade-Offs:

- Two paths serve the same document, a small surface to keep in step (one constant, `AI_CATALOG_PATHS`).
- A shortlink domain's catalog describes the admin host's services, not the domain.
- `application/json` instead of the drafts' own media types.

Risks & Mitigations:

- The drafts change `specVersion`, field names or media types → the document lives in one function with direct tests; a change is one edit in core and a release.
- `CLOUDFLARE_WORKER_ADMIN_HOSTNAME` is empty or names another admin host → the redirect Worker answers `404` while it is not a hostname, and `slingshot domain attach` and `verify --discovery` refuse a catalog whose entries are not on the configured admin host (ADR [0024](0024-dns-aid-records-are-written-by-domain-attach-after-their-documents-answer-200.md)).

Follow-Up Actions:

- When ARD and AI Catalog settle, revisit `specVersion`, the media types (`application/ai-catalog+json`, `application/ard+json`) and dropping the `ai-catalog.json` path.

## Amendments

- 2026-12-28, issue [#76](https://github.com/andrewconnell/slingshot/issues/76): "Nothing else agent-facing exists" no longer holds. Scanners and agents that start at `/` (such as `isagentready.com`) got a `404` and never reached the documents above. The admin Worker now serves `/` (HTML with JSON-LD site identity, or Markdown when `Accept` prefers `text/markdown`, with `Vary: Accept`), `/llms.txt` and `/robots.txt`. `/` carries RFC 8288 `Link` headers: `api-catalog`, `service-desc` (the OpenAPI description), `service-doc` (the docs) and `describedby` (the MCP server card). All three are built from the configured origin in `packages/admin/src/web/home.ts`, cached for 5 minutes, and `/` keeps the strict page headers of the sign-in pages. The catalog decision is unchanged. The MCP server stays OAuth-only, and the server card is unchanged: SEP-2127 nests `authentication` in `remotes` and has no top-level `auth`.
- 2026-12-28, issue [#79](https://github.com/andrewconnell/slingshot/issues/79): the admin Worker also serves `/sitemap.xml`, listing `/` and `/llms.txt`, and `/robots.txt` names it in a `Sitemap:` line.

## References

- Issue: [#8](https://github.com/andrewconnell/slingshot/issues/8)
- PR: [#28](https://github.com/andrewconnell/slingshot/pull/28)
- Design: `docs/superpowers/specs/issue-1066-20261212-slingshot-shortlinks-design.md` (sections "Redirect Worker" step 1, "Discovery documents", "Agent discovery")
- Code: `packages/core/src/discovery.ts`, `packages/admin/src/web/app.ts`, `packages/admin/src/web/home.ts`, `packages/redirect/src/index.ts`
- Related ADRs: [0001](0001-cloudflare-only-architecture.md), [0019](0019-the-mcp-server-is-a-stateless-agents-sdk-handler.md), [0024](0024-dns-aid-records-are-written-by-domain-attach-after-their-documents-answer-200.md)
