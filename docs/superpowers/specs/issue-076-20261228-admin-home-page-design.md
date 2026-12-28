# Admin host home page, llms.txt and robots.txt

- Issue: [#76](https://github.com/andrewconnell/slingshot/issues/76)
- Status: approved 2026-12-28

## Intent

Agent-readiness scanners such as `isagentready.com`, and agents that know only the admin hostname, start at `/`. The admin host answers `404` there today, so they never reach the discovery documents that already answer (server card, `ai-catalog.json` / `ard.json`, `api-catalog`, `openapi.json`, OAuth metadata). Give them a front door, and pick up the scanner's readability checks on the way.

## Goals

- `GET` and `HEAD /` answer `200` with a server-rendered HTML page: `lang`, title, one `h1`, `header`/`main`/`footer` landmarks, descriptive link text, and JSON-LD site identity (`WebSite` and `SoftwareApplication`, linked by `@id`).
- `Accept: text/markdown` on `/` returns the same content as Markdown; both answers carry `Vary: Accept`.
- `/` carries RFC 8288 `Link` headers: `api-catalog` to `/.well-known/api-catalog`, `service-desc` to `/openapi.json`, `service-doc` to the docs, `describedby` to the MCP server card.
- `/llms.txt`: Markdown starting with an H1, a blockquote summary, and links only to pages that answer `200`.
- `/robots.txt`: `User-agent: *`, the discovery paths allowed, `/api/`, `/authorize` and `/oauth/` disallowed. Cloudflare's managed content signals are added in front of it by the zone setting.
- The home page uses the existing strict page headers (CSP with no script, `frame-ancestors 'none'`, `X-Frame-Options`, `no-referrer`), but is cacheable (`public, max-age=300`) because it holds nothing per person.

## Non-goals

- Listing MCP tools without sign-in. The MCP server stays OAuth-only.
- The server card is unchanged: SEP-2127 has no top-level `auth`; it nests `authentication` in `remotes`, which can follow when that SEP settles.
- Nothing on the redirect Worker: a shortlink domain's `/` is the root destination.

## Anti-goals

- No committed hostname: every URL is built from `adminOrigin(env)`.
- No instance data beyond the hostname and version; no script on the page.

## Approaches

- **Routes in the admin web app (chosen):** next to the discovery routes, built per request from the configured origin, tested in the Workers pool.
- A static site on the admin hostname: a second deploy target for three small documents.
- Pages from the redirect Worker: the wrong host.

## Left to the builder

- Wording and styling of the page; the content of `llms.txt` beyond the required shape.
- ADR 0023 gets an amendment for the new documents.
