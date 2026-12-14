---
number: "0019"
title: The MCP server is a stateless Agents SDK handler behind the OAuth provider
status: Accepted
approval_date: 2026-12-13
---

# The MCP server is a stateless Agents SDK handler behind the OAuth provider

## Context

### Problem

The admin Worker must serve an MCP server at `/mcp` whose tools manage links, templates, domains, tokens, stats, reports and bulk changes (issue [#6](https://github.com/andrewconnell/slingshot/issues/6)). The design assumed the Agents SDK's `McpAgent`, which runs each MCP session in a Durable Object. `agents` 0.36.0, the version this work installs, marks `McpAgent` deprecated and feature-frozen, and documents `createMcpHandler` with an MCP SDK v2 `McpServer` factory as the way to serve MCP from a Worker.

### Current State

- `/mcp` is mounted in `OAuthProvider`'s `apiHandlers` behind `guardApi`, like `/api`, and answers `501` (ADR [0013](0013-admin-sign-in-is-an-oauth-server-with-an-allow-list.md)).
- The services in `src/{links,domains,templates,tags}/` are the only writers, and the REST routes validate their input with zod schemas (ADR [0014](0014-admin-writes-go-through-services-with-kv-write-through-and-reconcile.md)).
- The admin `wrangler.toml` has no Durable Object binding and no `[[migrations]]`. Every instance value reaches the Worker only through the deploy workflow (`.claude/rules/WORKERS.md`).
- ADR [0001](0001-cloudflare-only-architecture.md) listed "an MCP server (Durable Objects through the Agents SDK)" among the admin Worker's needs.

### Goals

1. MCP gets exactly the REST API's auth: an OAuth access token with scope `admin` or an API token, and the allow-list re-check for OAuth callers.
1. Each tool validates with the REST schemas and calls the same services in-process, so MCP and REST cannot drift.
1. No new binding, migration, secret or workflow change.
1. Issue [#7](https://github.com/andrewconnell/slingshot/issues/7) (MCP Apps, CSV) can add tools and resources to the same server.

### Constraints & Considerations

- No tool needs elicitation, sampling or a server-to-client message: a bulk confirm is a second tool call (ADR [0020](0020-bulk-changes-are-stored-dry-run-plans.md)).
- `OAuthProvider` already adds CORS to every API-route response and answers preflights.
- `src/index.ts` already answers `421` to any origin but the configured admin origin.
- Most MCP clients today speak protocol `2025-11-25` or older.

### Options Considered

**Option 1: `McpAgent` on a Durable Object.**

- Summary: one Durable Object per MCP session, as the design assumed.
- Pros: sessions, a server-to-client stream, elicitation.
- Cons: deprecated and feature-frozen in `agents` 0.36.0; needs a DO binding and a `[[migrations]]` entry in `wrangler.toml`, and a DO to operate, for features no tool uses.

**Option 2: a hand-rolled JSON-RPC endpoint.**

- Summary: parse MCP's JSON-RPC in a Hono route.
- Pros: no MCP library.
- Cons: re-implements protocol versions, the streamable HTTP transport, schema conversion and tool listing, and must track every protocol revision.

**Option 3: the stateless `createMcpHandler` from `agents/mcp/server` (chosen).**

- Summary: one fresh `McpServer` per request, built by a factory and served over stateless streamable HTTP.
- Pros: the SDK's supported path; no Durable Object, no session state, no configuration change; the server factory is plain code that tests and #7 can reuse.
- Cons: no session, so no elicitation, sampling or server-initiated message.

## Decision

| Item | Description |
| --- | --- |
| Chosen Solution | Option 3 |
| Rationale | Nothing in scope needs a session, and the stateless handler is the SDK's supported way to serve MCP from a Worker, with no binding to add |
| Rejected Alternatives | Option 1 (deprecated, and a DO binding and migration for features no tool uses); Option 2 (re-implements a moving protocol) |
| Key Assumptions | MCP clients send `POST` and can live without a server-initiated stream. `agents` 0.36.0 and `@modelcontextprotocol/server` 2.4.0 stay pinned exact |
| Implementation Outline | `packages/admin/src/mcp/handler.ts` (`mcpHandler`), `src/mcp/server.ts` (factory and registrars), `src/mcp/result.ts` (result shapes), `src/mcp/tools/*.ts` (32 tools) |
| Approval | 2026-12-13 |

The rules:

- **Mounting and auth.** `apiHandlers['/mcp'] = guardApi(mcpHandler)`. Per request, `mcpHandler` parses `ctx.props` with `parseAuthProps` (`null` answers `401`, unreachable behind `guardApi`), builds the `ServiceContext` with `serviceContextOf(env, props, waitUntil)`, and passes it to the server factory by closure. It also passes `authContext: { props }`, so `getMcpAuthContext()` works for #7's code. Token tools follow `src/api/tokens.ts`: any caller of the account may list, create and revoke its tokens; `admin` is the only scope.
- **Handler options.** `route: '/mcp'`; `corsOptions: false`, because `OAuthProvider` already adds CORS and two layers would conflict; no `allowedHostnames`, because `src/index.ts` already gates the host; `allowedOriginHostnames` keeps the library default, so a browser page on another site gets `403` while non-browser clients (no `Origin`) and the MCP Inspector on `localhost` work; `legacy` keeps `'stateless'`, so `2025-11-25`-era clients are served by a fresh instance per request and `GET /mcp` answers `405`; `onerror` logs the error name only.
- **Responses.** Every `/mcp` response is `Cache-Control: no-store`, because a `create_token` result carries a plaintext token.
- **Tool results.** Success: a one-line summary text block, the data as a JSON text block, and `structuredContent` (always an object). No `outputSchema`: the REST response schemas in `/openapi.json` stay the contract. A thrown `ApiFailure` becomes `isError: true` with text `<code>: <message>` and `structuredContent: { error: { code, message } }`, the REST codes. Any other error becomes `internal_error` / `Something went wrong.` and one log line with the tool and error names only.
- **Inputs reuse the REST schemas.** Tool inputs are built from `CreateLinkBody`, `UpdateLinkBody`, the link filter shape, the domain and template body schemas, `CreateTokenBodySchema`, and the stats, report and bulk schemas, as `z.strictObject`. Numbers are JSON numbers (no `coerce`). `create_link` cannot set `source`, `shortioId` or `createdAt`; the short.io import stays a CLI-over-REST job.
- **Every tool is a REST operation too.** Six REST operations were added for stats, top links, the two reports and bulk dry run and apply. `get_link` by short URL has no operation of its own; its REST equivalent is `GET /api/links?domain=<host>&slug=<slug>`.
- **Tests over HTTP.** Tests send raw JSON-RPC to `/mcp` through the whole Worker (host gate, `OAuthProvider`, `guardApi`, handler) with `MCP-Protocol-Version: 2025-11-25`. `@modelcontextprotocol/client` is not used: it has no `workerd` export condition.
- **#7 seam.** `src/mcp/server.ts` exports `ToolRegistrar` and `MCP_REGISTRARS`; #7 appends its registrars there.

## Consequences

Positive Impacts:

- No Durable Object, binding, migration, secret or workflow change; `wrangler.toml` and `worker-configuration.d.ts` are unchanged.
- MCP and REST share auth, schemas, services and error codes.
- The server factory is plain code, so tests and #7 build on it directly.

Trade-Offs:

- No session: no elicitation, no sampling, no server-initiated message, no progress stream. A confirm is a second tool call.
- Each request builds a fresh server and registers every tool.
- The design spec's "Durable Objects (needed by the Agents SDK's MCP server)" stays as written; this ADR and ADR 0001 record the change.

Risks & Mitigations:

- A future tool needs elicitation or a server-to-client stream → revisit this ADR; the factory and registrars can be served from a stateful transport without changing the tools.
- The stateless `legacy` lane is dropped from a later `agents` release → both packages are pinned exact, and an upgrade is a reviewed change.
- `nodejs_compat` (needed for `node:async_hooks`) is on by default only from compatibility date 2026-08-04 → the admin's date is 2026-12-08; keep it on or after that date.

Follow-Up Actions:

- Done in issue [#7](https://github.com/andrewconnell/slingshot/issues/7): `registerCsvTools`, `registerEditorTools` and `registerAppResources` (the MCP Apps `ui://` resources, ADR [0021](0021-mcp-apps-are-self-contained-views-served-by-the-admin-worker.md)) are appended to `MCP_REGISTRARS`, with no change to the handler, auth or transport.

## Amendments

- 2026-12-13, issue [#7](https://github.com/andrewconnell/slingshot/issues/7): the server has 32 tools (`csv_export`, `csv_dry_run`, `open_link_editor` and the app-only `preview_open_graph` were added) and four `ui://` resources. `registerAppResources` stays last in `MCP_REGISTRARS`. `toolResult` takes `{ jsonText: false }` to leave out the JSON text block for a result too large to send twice (`preview_open_graph`'s image). The Follow-Up Actions were updated in place; the decision is unchanged.

## References

- Issue: [#6](https://github.com/andrewconnell/slingshot/issues/6)
- PR: [#23](https://github.com/andrewconnell/slingshot/pull/23)
- Design: `docs/superpowers/specs/issue-1066-20261212-slingshot-shortlinks-design.md` (section "MCP server and MCP Apps")
- Code: `packages/admin/src/mcp/handler.ts`, `packages/admin/src/mcp/server.ts`, `packages/admin/src/mcp/result.ts`
- Related ADRs: [0001](0001-cloudflare-only-architecture.md), [0013](0013-admin-sign-in-is-an-oauth-server-with-an-allow-list.md), [0014](0014-admin-writes-go-through-services-with-kv-write-through-and-reconcile.md), [0020](0020-bulk-changes-are-stored-dry-run-plans.md)
