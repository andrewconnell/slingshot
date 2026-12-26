---
number: "0021"
title: MCP Apps are self-contained views served by the admin Worker
status: Accepted
approval_date: 2026-12-14
---

# MCP Apps are self-contained views served by the admin Worker

## Context

### Problem

The design asks for four MCP Apps inside the MCP client (issue [#7](https://github.com/andrewconnell/slingshot/issues/7)): a link editor with an OpenGraph preview, a stats chart that marks the short.io cutover date, a bulk change diff with a Confirm button that writes nothing before the click, and a not-found report with a "create a link for this path" action. An MCP App (SEP-1865, stable `2026-01-26`) is an HTML resource that the host shows in a sandboxed iframe and that talks to the host over `postMessage` JSON-RPC. The views show text from anonymous scanners (not-found paths, referrer hosts) and from third-party pages (titles, OpenGraph values), and the admin Worker has no static asset pipeline to serve them from.

### Current State

- The MCP server is a stateless Agents SDK handler with 28 tools, registered through `MCP_REGISTRARS` (ADR [0019](0019-the-mcp-server-is-a-stateless-agents-sdk-handler.md)). Every tool returns a summary text block, a JSON text block and `structuredContent`.
- The repo tracks no JavaScript file (ADR [0005](0005-repository-code-is-typescript-only.md)). Wrangler bundles the admin Worker, which has no assets binding.
- The admin Worker fetches a destination's OpenGraph page under ADR [0015](0015-outbound-opengraph-fetching-policy.md), and stores the image URL without fetching the image.
- The spec's default CSP for a view allows `script-src` and `style-src` `'self' 'unsafe-inline'`, `img-src 'self' data:`, and `connect-src 'none'`.

### Goals

1. Four views, each opened by the tool whose result it shows.
1. A host without MCP Apps gets the same tools with the same text results.
1. Views read and write only through MCP tools, with the caller's own auth. They never make a network request.
1. Hostile text from tool results renders as text.
1. No new binding, secret, workflow change or tracked `.js` file.
1. A protocol mismatch with the official SDK fails CI.

### Constraints & Considerations

- Security: a view runs in the host's sandboxed iframe, and some hosts' sandboxes lack `allow-forms`, so a form's `submit` event never fires there.
- Technology: the stateless server never sees the client's `io.modelcontextprotocol/ui` capability after `initialize`, so it cannot register UI tools only for clients that support them. The spec allows registering them for every client.
- Size: every `resources/read` sends a view's whole document, and the Worker bundle carries all four.

### Options Considered

**Option 1: the ext-apps `App` class in each view.**

- Summary: bundle `@modelcontextprotocol/ext-apps`' `App` into every view.
- Pros: the official client side of the protocol.
- Cons: it pulls zod and the MCP client into every view: measured 649 KB minified, 147 KB gzipped per view, four times over in the Worker bundle and in every `resources/read`.

**Option 2: a UI framework with a static asset pipeline.**

- Summary: build the views with a component framework and serve them as Worker assets.
- Pros: familiar component model.
- Cons: a framework runtime in every view, an assets binding or a second build output, and more dependencies, for four small views of tables and one form.

**Option 3: framework-free TypeScript views with a bridge of our own, inlined by esbuild into a generated module (chosen).**

- Summary: each view is plain browser TypeScript that renders strings through an escaping `html` tag and speaks the protocol through a small bridge. esbuild bundles each view into one self-contained HTML document, written to a gitignored module the Worker imports and serves as a `ui://` resource.
- Pros: 16 to 23 KB per view (6 to 8 KB gzipped); no runtime dependency; no binding; nothing generated is tracked.
- Cons: the bridge is ours to keep in step with the spec; rendering and event delegation are hand-written.

## Decision

| Item | Description |
| --- | --- |
| Chosen Solution | Option 3 |
| Rationale | The views need ten protocol messages and plain HTML. A bridge of our own keeps each view about 30 times smaller than with `App`, and a conformance test against the official host side catches drift |
| Rejected Alternatives | Option 1 (649 KB per view, four times over); Option 2 (a framework and an asset pipeline for four small views) |
| Key Assumptions | Hosts follow SEP-1865 `2026-01-26`. `@modelcontextprotocol/ext-apps` stays pinned exact as a devDependency, so a protocol change is a reviewed upgrade |
| Implementation Outline | Views in `packages/admin/apps/<view>/` with shared code in `apps/shared/` (`bridge.ts`, `html.ts`, `mount.ts`, `narrow.ts`, `style.css`); build in `packages/admin/build-apps.mts`; resources and `appToolMeta` in `src/mcp/apps/views.ts`; tools in `src/mcp/tools/editor.ts` and `src/mcp/tools/csv.ts`; the image fetch in `src/og/fetch.ts` and `src/og/preview.ts` |
| Approval | Pending |

The rules:

- **Wire format.** Each view is one resource, `ui://slingshot/<view>.html`, with MIME type `text/html;profile=mcp-app`. The resource listing and contents carry `_meta.ui.prefersBorder: true` and no `csp`, because the spec's restrictive default is all the views need. A tool opens its view with `_meta: { ui: { resourceUri, visibility? }, "ui/resourceUri": <uri> }`; the flat key is deprecated but older hosts still read it, and the official `registerAppTool` writes both.
- **Which tool opens which view.** `get_link`, `create_link` and `update_link` stay UI-free, so an agent's own lookups do not open editors.

  | View | URI | Opened by | Calls |
  | --- | --- | --- | --- |
  | Link editor | `ui://slingshot/link-editor.html` | `open_link_editor` | `create_link`, `update_link`, and the app-only `preview_open_graph` |
  | Stats chart | `ui://slingshot/stats.html` | `get_stats` | `get_stats` again for a new range |
  | Bulk diff | `ui://slingshot/bulk-diff.html` | `bulk_dry_run`, `csv_dry_run`, `bulk_confirm` | `bulk_confirm`, only on the Confirm click |
  | Not-found report | `ui://slingshot/not-found.html` | `not_found_report` | `create_link` |

- **Every client gets every tool.** UI tools are registered for every client, and every tool keeps its text result, so a host without MCP Apps works as before. `preview_open_graph` has `visibility: ["app"]`, so a host hides it from the model.
- **Our own bridge.** `apps/shared/bridge.ts` speaks protocol `2026-01-26` with ten messages: `ui/initialize`, `ui/notifications/initialized`, `tool-input`, `tool-result`, `tool-cancelled`, `host-context-changed`, `size-changed`, `tools/call`, `ping` and `ui/resource-teardown`. Everything from the host is `unknown` and narrowed. The bridge never throws at the host: `callTool` always resolves to an outcome, a request the host does not answer in 60 s ends as `timeout`, and a message of an unexpected shape is ignored. `apps/test/bridge-conformance.test.ts` runs the bridge against ext-apps' own host `AppBridge` 2.0.4, a devDependency that is pinned exact and never bundled.
- **Rendering.** Views render through the escaping `html` tagged template and assign only its output to `innerHTML`. No `href` or `src` is built from tool data, except an `<img>` whose source is a `data:image/(png|jpeg|gif|webp);base64,` URL.
- **No network.** Views make no `fetch`, XHR or other request; the default CSP's `connect-src 'none'` enforces it in the host. Data comes from the tool result that opened the view and from tool calls through the host, which run with the caller's MCP auth. In tests, `apps/test/no-network.ts` makes `fetch` and XHR throw and records any request happy-dom would make.
- **Forms in a sandbox.** A host's iframe sandbox without `allow-forms` blocks form submission before the `submit` event fires. `apps/shared/mount.ts` therefore runs a form's action on the click of its submit button (default prevented, `reportValidity()` first), and keeps the `submit` event as a fallback for a submit with no button behind it. An action never runs twice for one submit.
- **Build.** `build-apps.mts` bundles each `apps/<view>/main.ts` with esbuild (IIFE, browser, `es2022`, minified), inlines it with `apps/shared/style.css` into one HTML document, and writes all of them to `src/mcp/apps/views.gen.ts` (`VIEW_HTML`). The file is gitignored by the root `*.gen.ts` rule and never committed. The build refuses a bundle that contains `</script` or `<!--`, and a stylesheet that contains `</style`, because either would break the inlined element. `npm run apps:build -w packages/admin` runs first in the admin `typecheck`, `test` and `test:coverage` scripts, and is the admin `wrangler.toml` `[build] command` (with `watch_dir = "apps"`). Wrangler runs `[build]` on `wrangler types`, `wrangler dev` and `wrangler deploy`, so the deploy workflow builds the views with no change.
- **Testing.** `tsconfig.apps.json` type-checks `apps/` against the DOM libraries. `vitest.apps.config.mts` runs the view tests in happy-dom with istanbul at 100% coverage; each `apps/<view>/main.ts` is one `startView` call and is left out of coverage, as the CLI leaves out `src/bin.ts`. The Workers project tests the serving: resources, `_meta`, and that each document is self-contained.
- **Link editor.** `open_link_editor` is read-only and model-visible: input `{ id?, destination?, domain? }`, result `{ link, prefill, domains }`. Its REST equivalent is `GET /api/links/{id}` plus `GET /api/domains`. A new link is saved with `create_link` without `template`, so the domain's default template applies, as with `POST /api/links`; status and passthrough start unset and are sent only when the user sets them. An edit sends `update_link` with only the fields the user changed, and no `updated_at` guard: a concurrent change to another field is kept.
- **OpenGraph preview.** The default CSP blocks remote images, and `resourceDomains` handling differs between hosts, so the server fetches the image: `preview_open_graph` (REST `GET /api/og-preview`) returns the card and the image as a `data:` URL, never stored. The image fetch rules are in ADR 0015.
- **Stats chart.** At most 180 bars: buckets of `ceil(days / 180)` days from `from`, the last one possibly shorter, each stacking short.io clicks under edge clicks. A dashed line marks each `cutovers` date inside the range: a domain's first edge day, derived and never stored (see `packages/admin/README.md`).
- **Bulk diff.** The view calls `bulk_confirm` only on the Confirm click, with a 180 s timeout, because a confirm of 100 items can take about two minutes. A timeout, `internal_error` or a JSON-RPC error says some changes may have been applied and warns that CSV rows that create a link with an empty slug are not protected from a second create; none of them shows Confirm again. After a confirm was tried, the view never says nothing was written.
- **Not-found paths.** A path is shown as text and is a slug candidate only when it passes core's `isValidSlug`, case kept, after one leading `/` is removed. The view accepts both forms because the redirect Worker records the path without the leading `/` while older data and test seeds have it. The nightly roll-up of issue [#9](https://github.com/andrewconnell/slingshot/issues/9) writes `not_found_daily.path` as the redirect Worker records it: the URL path without its leading `/`, case kept, at most 256 characters (ADR [0026](0026-the-nightly-roll-up-replaces-each-day-from-analytics-engine.md)).
- **Deviation from the spec: not one click.** The spec asks for a one-click "create a link for this path". A link needs a destination, so "Create link" opens a form with the path as the slug, the user types the destination, and Save calls `create_link`.

## Consequences

Positive Impacts:

- Four views at 16 to 23 KB each, with no runtime dependency, binding, secret or workflow change, and no tracked `.js` file.
- Views have no network access of their own, so a hostile value can at most mislead a reader, never call out.
- Hosts without MCP Apps keep the text results.
- The conformance test fails CI when the bridge and the official `AppBridge` disagree.

Trade-Offs:

- The bridge, rendering and event delegation are code we maintain.
- `typecheck` builds the views twice, once directly and once through `wrangler types` (about 1 s).
- Creating a link from a not-found path takes two steps, not one click.
- A model that calls `get_stats`, `not_found_report`, `bulk_dry_run`, `csv_dry_run` or `bulk_confirm` opens a view in a host with MCP Apps, whether or not the user wanted one.

Risks & Mitigations:

- Hosts differ in ways tests cannot reach: a sandbox without `allow-forms`, a second view opened for a view's own `tools/call`, and `<option selected>` handling that happy-dom gets wrong → check each view in Claude and ChatGPT after the merge.
- The protocol changes → ext-apps is pinned exact, and the conformance test runs on every PR.
- A host ignores `visibility: ["app"]` → the model sees `preview_open_graph`, which is read-only and stores nothing.
- A host applies no CSP → the views make no request of their own, and they never build a URL attribute from tool data.

Follow-Up Actions:

- Try each view in Claude and ChatGPT once deployed.
- Done in issue [#9](https://github.com/andrewconnell/slingshot/issues/9): the nightly roll-up writes `edge` rows to `click_daily`, so the chart's cutover marks appear, and writes `not_found_daily.path` in the format above (ADR [0026](0026-the-nightly-roll-up-replaces-each-day-from-analytics-engine.md)).
- Not in scope: `ui/update-model-context` and `ui/message` from views.

## Amendments

- 2026-12-14, issue [#9](https://github.com/andrewconnell/slingshot/issues/9) (nightly roll-up, ADR [0026](0026-the-nightly-roll-up-replaces-each-day-from-analytics-engine.md)). The decision is unchanged. The Not-found paths rule and the Follow-Up Actions were updated in place: the roll-up now writes `edge` rows to `click_daily` and `click_breakdown`, and `not_found_daily.path` without its leading `/`, case kept, at most 256 characters, exactly as the event records it. Rows written with a leading `/` by older seeds are still accepted by the view.

## References

- Issue: [#7](https://github.com/andrewconnell/slingshot/issues/7)
- PR: [#25](https://github.com/andrewconnell/slingshot/pull/25)
- Design: `docs/superpowers/specs/issue-1066-20261212-slingshot-shortlinks-design.md` (section "MCP server and MCP Apps")
- MCP Apps: SEP-1865, `specification/2026-01-26/apps.mdx` in the `modelcontextprotocol/ext-apps` repository
- Code: `packages/admin/apps/`, `packages/admin/build-apps.mts`, `packages/admin/src/mcp/apps/views.ts`, `packages/admin/src/mcp/tools/editor.ts`
- Related ADRs: [0005](0005-repository-code-is-typescript-only.md), [0015](0015-outbound-opengraph-fetching-policy.md), [0019](0019-the-mcp-server-is-a-stateless-agents-sdk-handler.md), [0020](0020-bulk-changes-are-stored-dry-run-plans.md), [0022](0022-csv-bulk-edit-format-and-apply.md), [0026](0026-the-nightly-roll-up-replaces-each-day-from-analytics-engine.md)
