# Admin home page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** serve `/`, `/llms.txt` and `/robots.txt` on the admin host.
**Architecture:** one module `packages/admin/src/web/home.ts` builds the three documents from the origin; `app.ts` routes them.
**Tech Stack:** Hono, Workers Vitest pool.
**Spec:** `docs/superpowers/specs/issue-076-20261228-admin-home-page-design.md`

## Global Constraints

- URLs only from `adminOrigin(env)`; docs URL `https://github.com/andrewconnell/slingshot#readme`.
- Page headers: `PAGE_HEADERS` except `Cache-Control: public, max-age=300`.
- Unknown paths keep the JSON `404`.

## Review Focus

- `HEAD /` answers without a body, with the same headers.
- `Accept: text/markdown` with q-values or alongside `text/html` (browser order wins: HTML unless markdown is preferred).
- `/index.html`, `/llms.txt/` and other near paths stay `404`.
- Every link in `llms.txt` and the `Link` header answers `200`.
- JSON-LD contains no `</script>` breakout (values are not user input, but escape `<`).

### Task 1: Documents and routes

**Files:** Create `packages/admin/src/web/home.ts`, `packages/admin/test/home.test.ts`; Modify `packages/admin/src/web/app.ts`.

**Interfaces:** `homeLinks(origin: string): string`, `homeHtml(origin: string, version: string): string`, `homeMarkdown(origin, version): string`, `llmsTxt(origin, version): string`, `robotsTxt(): string`, `prefersMarkdown(accept: string | undefined): boolean`.

- [ ] Write tests: `/` 200 HTML with Link header naming all four rels, JSON-LD parseable, `Vary: Accept`; markdown negotiation; HEAD; `/llms.txt` H1 + blockquote + every linked path 200; `/robots.txt` has `User-agent: *` and the disallows; near paths 404.
- [ ] Run, see them fail.
- [ ] Implement, run `npm test -w packages/admin` and `npm run typecheck`.
- [ ] Commit `feat(admin): serve a home page, llms.txt and robots.txt`.

### Task 2: Docs

- [ ] Amend ADR 0023 and note the documents in `docs/setup.md` "Rate-limit" or discovery text where relevant; commit `docs:`.
