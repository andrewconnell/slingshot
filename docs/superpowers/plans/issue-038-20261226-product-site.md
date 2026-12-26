# Product Site Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A tested one-page site and agent runbook for Slingshot in `site/`, merged with publishing off.

**Architecture:** Copy the shared product-site template, then add four general features: includes from a repo doc, Mermaid diagrams rendered to committed SVGs, an architecture section and a two-path setup section. Content stays in `site/content/`. Four workflows test, deploy, scan and watch the site, and the last three do nothing until `CI_SITE_DEPLOY_ENABLED` is `true`.

**Tech Stack:** TypeScript, Vite 8, React 19, Tailwind 4, Vitest, Playwright, Mermaid, GitHub Pages.

**Spec:** [`docs/superpowers/specs/issue-038-20261226-product-site-design.md`](../specs/issue-038-20261226-product-site-design.md)

## Global Constraints

- Start only after the setup docs PR is merged. Rebase on `main` first: this plan uses `docs/setup.md` and `scripts/doc-includes.mts` from it.
- Template sources: `site/` and `test-site.yml` from `andrewconnell/purge-or-keep`; `site-pages.yml`, `site-agent-checks.yml`, `site-monitor.yml`, `site/scripts/agent-docs/workflow.test.mts` and `docs/site.md` from `andrewconnell/zonekeeper`. Clone both fresh and record the commits in the PR body.
- `links.example.com` is the admin hostname and `go.example.com` the shortlink domain, everywhere. No "Used on" section.
- The site never says pre-release. It never promises that an agent does a step the design gives to a person.
- `site/` is outside the root workspace. The Pages build needs no browser and no root `npm install`.
- Exact dependency versions, TypeScript only, SHA-pinned actions, least-privilege jobs. Run `npm run actions:lock` after any `uses:` change.
- Never dispatch `site-pages.yml`, set `CI_SITE_DEPLOY_ENABLED`, or enable Pages in this PR.
- Component and generator changes stay general: no Slingshot text outside `site/content/`, `site/test/facts.test.ts`, `site/tools/screenshot.mts` and the package metadata.
- PR title: `docs: add the product site`. It must not bump the version.

## Review Focus

- A setup command changes in `docs/setup.md` and the runbook goes stale: the build copies it, and an unknown or unused block fails. Pinned in Task 2.
- A diagram's source is edited without rendering it again: the hash test fails. Pinned in Task 3.
- A phone visitor gets an unreadable diagram or a page that scrolls sideways. Pinned in Tasks 3 and 7.
- Publishing starts early, or on someone's fork, because one job misses the switch: a test checks every job. Pinned in Task 8.
- The runbook tells an agent to handle a secret itself: a test limits where secrets are set. Pinned in Task 5.

## Files

| File | Responsibility |
| --- | --- |
| `site/content/**` | all copy, the runbook, the Mermaid sources and the images |
| `site/src/content/{types,load}.ts` | new content fields and their validation |
| `site/src/components/{Diagram,Architecture}.tsx` | new; `HowItWorks`, `QuickStart` and `App` are extended |
| `site/src/generate/markdown.ts` | diagrams, architecture and the setup order in `index.md` |
| `site/tools/diagrams.mts`, `site/tools/diagrams/lib.mts` | render the SVGs; hash and theme |
| `site/tools/screenshot.mts` | capture the stats MCP App with example data |
| `site/test/facts.test.ts` | the site's claims against this repo |
| `.github/workflows/{test-site,site-pages,site-agent-checks,site-monitor}.yml` | test, publish, scan, watch |
| `docs/site.md` | how to work on the site |

---

### Task 1: The template builds as Slingshot

**Files:** Create `site/` without `node_modules`, `dist`, `.build` or the old visual baselines. Modify the product-specific files listed below.

**Interfaces:**
- Produces: `loadSite({ root, version, analytics }): SiteData`, `realSite()` and `contentCopy()` from the template, now loading Slingshot content.

- [ ] **Step 1: Copy the template** and run `npm ci && npm test` in `site/` before editing. Expected: only the facts test fails, because it reads the other project's files.
- [ ] **Step 2: Change the tests first.** In the tests that name the old product (`load`, `generate`, `agent-parity`, `analytics`, `analytics-config`, `tools`, `monitor`, `src/App.test.tsx`), expect Slingshot, `https://slingshot.andrewconnell.com/`, no Marketplace link, no "Used on" section, and a hero chip with the agent prompt only. Replace `facts.test.ts` with one test: `product.version` equals the root `package.json` version.
- [ ] **Step 3: Run `npm test`.** Expected: those tests fail on the old values.
- [ ] **Step 4: Set the identity.** `package.json` name `slingshot-site` and its description; `DEFAULT_URL` in `tools/monitor/lib.mts`; the default URL in both `scripts/verify-*.sh`; and `content/site.yml` with these values:

    - `url: https://slingshot.andrewconnell.com/`, and title "Slingshot: self-hosted shortlinks on Cloudflare, run by your agents"
    - tagline "Shortlinks you own, run by your agents."
    - `repoUrl: https://github.com/andrewconnell/slingshot`, `npmUrl` for `@andrewconnell/slingshot-cli`, `operatingSystem: Cloudflare Workers`, and `versionFrom: ../package.json`
    - content signals, author, theme colors and the `analytics` block as in the template, with `{{repo}}` links
    - neither `installCommand` nor `workflowLine`; hero buttons "Read the setup guide" (`#quick-start`), "Agent runbook" (`llms.txt`) and "View on GitHub"
    - `agent.prompt`, word for word from the design

    Remove `usedOn` and the Marketplace footer link. Keep the sections and `llms.txt` minimal but valid; Tasks 5 and 6 write them.
- [ ] **Step 5: Run** `npm run typecheck && npm test && npm run build`. Expected: pass, and `dist/` holds `index.html`, `index.md`, `llms.txt`, `robots.txt` and `sitemap.xml`. `grep -ri "purge" site --exclude-dir=node_modules --exclude-dir=dist --exclude-dir=.build` prints nothing.
- [ ] **Step 6: Commit** `docs: start the site from the shared template`.

### Task 2: The runbook includes blocks from the setup guide

**Files:** Modify `site/src/content/load.ts`, `site/content/site.yml`, `site/test/helpers.ts`, `site/test/load.test.ts`.

**Interfaces:**
- Consumes: `readIncludes` and `fillIncludes` from `scripts/doc-includes.mts`.
- Produces: an optional top-level `includesFrom` in `site.yml`, a path relative to `site/`. Here it is `../docs/setup.md`. `SiteData.llms` has every `{{> name}}` filled.

- [ ] **Step 1: Write the failing tests.** `contentCopy()` also copies `docs/setup.md` beside its `package.json`.

| Test | Asserts |
| --- | --- |
| `fills includes in llms.txt` | the output has the `fork` block's text and no `{{>` |
| `fails on an unknown include` | `{{> nope}}` throws a `ContentError` naming `content/llms.txt` and `nope` |
| `fails on an unused block` | removing one reference throws and names the block |
| `leaves included text alone` | a block containing `{{version}}` is copied literally |
| `works without includesFrom` | a site with neither the key nor any reference loads |

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** Fill the placeholders first and the includes second, and rethrow parser errors as `ContentError`. Until Task 5 writes the runbook, `llms.txt` names every block once under a single heading.
- [ ] **Step 4: Run** `npm run typecheck && npm test && npm run build`. Expected: pass.
- [ ] **Step 5: Commit** `docs: fill the site runbook from the setup guide`.

### Task 3: Diagrams

**Files:** Create `site/content/diagrams/{redirect,architecture}.mmd`, `site/tools/diagrams.mts`, `site/tools/diagrams/lib.mts`, `site/src/components/Diagram.tsx`, `site/test/diagrams.test.tsx`, and four SVGs at `site/content/images/diagram-<name>-{light,dark}.svg`. Modify `types.ts`, `load.ts`, `markdown.ts`, `HowItWorks.tsx`, `package.json`.

**Interfaces:**
- Produces, in `types.ts`: `interface DiagramAsset { image: ImageAsset; source: string }`, and `HowItWorksSection.diagram?: DiagramAsset`.
- Produces, in `load.ts`: `diagram(r, root, data): DiagramAsset | undefined`, read from the front matter keys `diagram` (a name) and `diagramAlt`. Either key without the other is an error. Task 4 uses it.
- Produces, in `tools/diagrams/lib.mts`: `type Theme = "light" | "dark"`, `THEMES: Record<Theme, object>`, `sourceHash(source: string, theme: Theme): string` (SHA-256 of the source and the theme's JSON) and `readHash(svg: string): string | undefined` (the root element's `data-source-hash`).
- Produces: `<Diagram diagram={DiagramAsset} />`, and `npm run diagrams`.

- [ ] **Step 1: Write the failing tests.**

| Test | Asserts |
| --- | --- |
| `every SVG matches its source` | for each `.mmd` and theme, `readHash(svg)` equals `sourceHash(source, theme)` |
| `every SVG stands alone` | no `<script`, no `<foreignObject`, no `http` reference except XML namespaces, and numeric `width` and `height` |
| `the hash follows the source and the theme` | changing either changes it |
| `loads a diagram` | the section has the image pair, its alt text and the Mermaid source |
| `refuses an incomplete diagram` | a missing `.mmd`, a missing SVG, or `diagram` without `diagramAlt` throws |
| `index.md carries the source` | a fence tagged `mermaid` holds the exact source, followed by the alt text |
| `the page shows the image` | `<Diagram>` renders both themed images with the alt text and no Mermaid source |

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Write the two sources**, top to bottom (`flowchart TD`), with at most 12 words in a label. They show exactly what the design's "Diagrams" section lists. Check each arrow against ADR 0001 and both Worker READMEs. The redirect diagram also has the not-found path, so it does not suggest every slug redirects.
- [ ] **Step 4: Implement `tools/diagrams.mts`.** Add `mermaid` as an exact dev dependency. Open a blank page in the Playwright browser, load Mermaid's browser bundle from `node_modules`, and render with `securityLevel: "strict"`, `htmlLabels: false`, `deterministicIds: true`, `useMaxWidth: false` and the theme's colors from `src/index.css`. An SVG in an `<img>` cannot use the page's fonts, so load Sora before rendering and embed the same `@fontsource/sora` latin woff2 in the SVG. Otherwise labels are measured in one font and drawn in another.
- [ ] **Step 5: Render** with `npm run diagrams`, twice. Expected: the second run changes no file. Open all four SVGs and look at them.
- [ ] **Step 6: Implement the loader, the component and the `index.md` output.** Show the diagram above the steps, at most its natural width and scaled down to fit.
- [ ] **Step 7: Run** `npm run typecheck && npm test && npm run build`. Expected: pass.
- [ ] **Step 8: Commit** `docs: add diagrams to the site`.

### Task 4: Architecture section and the two setup paths

**Files:** Create `site/src/components/Architecture.tsx`, `site/content/sections/architecture.md`. Modify `types.ts`, `load.ts`, `markdown.ts`, `App.tsx`, `QuickStart.tsx`, `src/App.test.tsx`, `test/load.test.ts`, `test/generate.test.ts`.

**Interfaces:**
- Consumes: `DiagramAsset`, `diagram()` and `<Diagram>` from Task 3.
- Produces: `interface ArchitectureSection extends SectionIntro { diagram: DiagramAsset }`, `SiteContent.architecture?`, and `ARCHITECTURE_ID = "architecture"`. The section file is front matter only; a body is an error.
- Produces: `QuickStartSection.paths?: { agent: string; manual: string }`, the two path headings. With it, the agent path renders first and full width, then the steps. Without it, the layout is unchanged.

- [ ] **Step 1: Write the failing tests.** The page order is hero, screenshot, how it works, architecture, features, setup. The header links to Architecture. With `paths`, "Give it to your agent" and its prompt come before "Do it yourself" in both the HTML and `index.md`, and the prompt appears once in the setup section. `paths` without an `agent` block throws. Without `paths`, both outputs match the template's current order.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement,** then run `npm run typecheck && npm test && npm run build`. Expected: pass.
- [ ] **Step 4: Commit** `docs: add architecture and setup paths to the site`.

### Task 5: The agent runbook

**Files:** Modify `site/content/llms.txt`. Create `site/test/runbook.test.ts`.

**Interfaces:** Consumes the include blocks of `docs/setup.md`.

- [ ] **Step 1: Write the failing tests** against `realSite().llms`.

| Test | Asserts |
| --- | --- |
| `has the steps in order` | the `##` headings equal the list in Step 3 |
| `leaves secrets to the human` | `gh secret set` for a token or client secret appears only under "Stop: the human enters the secrets"; the other `gh secret set` lines name only ids, client ids, the hostname and the allow-list |
| `never asks for a secret in the chat` | the secrets rules are present, and no line outside them contains `paste` with `token` or `secret` |
| `never bypasses a guard` | no `force=true`, `wrangler deploy`, `wrangler secret` or ` --remote` |
| `every step has a check` | each step section contains `Check:` with a command or an observable result, and `Otherwise, stop and report` |
| `says when clicks appear` | it names the 02:30 UTC run, and that `curl` does not count as a visit |

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Write the runbook** with these headings, taking every command and table from the includes:

    1. Agree on scope
    1. Keep secrets with the human
    1. Check prerequisites
    1. Fork the repository at the latest release
    1. Enable Actions on the fork
    1. Create the Cloudflare resources
    1. Stop: the human creates the sign-in app
    1. Stop: the human creates the tokens
    1. Set the ids and the allow-list
    1. Stop: the human enters the secrets
    1. Deploy
    1. Stop: the human attaches the admin hostname
    1. Connect to the MCP server
    1. Add the shortlink domain
    1. Create the first link
    1. Hand back to the human
    1. Update or remove it later

    Follow the design's "Who does what" table and "Runbook rules" exactly. "Agree on scope" states the cost first, then settles the Cloudflare account, the fork's owner, both hostnames, whether either is already in use, and whether that account already runs Slingshot. If it does, stop: the Worker names are fixed, and a second install would replace the first. It also lists what needs explicit approval. An agent's shell commands do not share variables, so no step may rely on one set in an earlier step. If the MCP client loads a new server only after a restart, tell the human how to resume at that step.
- [ ] **Step 4: Run the tests and the build, then read `dist/llms.txt` from top to bottom** as an agent that knows nothing else. Fix every instruction that needs outside knowledge.
- [ ] **Step 5: Commit** `docs: add the agent setup runbook`.

### Task 6: Screenshot, copy and facts

**Files:** Create `site/tools/screenshot.mts`, `site/content/images/stats-{light,dark}.png`. Modify `site/content/site.yml`, `site/content/sections/*.md`, `site/test/facts.test.ts`, `site/package.json`.

**Interfaces:**
- Consumes: `VIEW_HTML.stats` from `packages/admin/src/mcp/apps/views.gen.ts`, built by `npm run apps:build -w packages/admin`.
- Produces: `npm run screenshot`. It is run by hand and needs the root `npm install`. CI never runs it.

- [ ] **Step 1: Write the failing facts tests.** Pages in this repo are resolved from `{{repo}}/blob/main/<path>#<heading>` links.

| Test | Asserts |
| --- | --- |
| `links resolve` | every linked file exists, and every fragment matches a heading in it, on the page and in the runbook |
| `names real tools and commands` | every backticked `snake_case` name is in the tool table of `packages/admin/README.md`; every `slingshot <command>` is in the command table of `packages/cli/README.md` |
| `shows no operator's values` | every hostname in the content, the diagrams and the runbook is on an explicit allowlist: `example.com` and its subdomains, the site itself, and the public sites it links to |
| `is not called pre-release` | no "pre-release" in any output |
| `matches the license and version` | both equal the root `package.json` |

- [ ] **Step 2: Implement `tools/screenshot.mts`.** Load the built view in an iframe in the Playwright browser and play the host: answer `ui/initialize` with the theme in `hostContext`, and after `ui/notifications/initialized` send `ui/notifications/tool-result` with example `StatsData` in `structuredContent`. The data is a fixed 30-day range for the link `https://go.example.com/launch` with believable daily counts and breakdowns, and no cutover. Capture both themes at 2x and the same size. Import the generated module by a computed path, so the site's type-check does not need the root install.
- [ ] **Step 3: Run it and look at both images.** They show the chart, not an error or a loading state.
- [ ] **Step 4: Write the copy** with the `andrew-connell-writing-voice-and-style-guidelines` skill, in the page order and with the six features the design names. The agent card uses the design's pitch word for word. The screenshot caption says the data is an example. "Do it yourself" is a 4 or 5 step outline without commands that ends at `docs/setup.md`. State only what the repo's docs support.
- [ ] **Step 5: Run** `npm run typecheck && npm test && npm run build`. Expected: pass.
- [ ] **Step 6: Commit** `docs: write the site copy and screenshot`.

### Task 7: Social card, favicon and browser tests

**Files:** Modify `site/public/favicon.svg`, `site/public/social.png`, `site/tools/social-image.mts` (the mark), `site/e2e/page.spec.ts`, `site/e2e/analytics.spec.ts`. Create the baselines in `site/e2e/visual.spec.ts-snapshots/`.

- [ ] **Step 1: Update the browser specs.** The hero has one prompt chip and no tabs. Add to `page.spec.ts`: both diagrams load with a non-zero natural width in each theme; on the mobile project each diagram is at least 300 px wide and the page does not scroll sideways; and the no-JavaScript page shows both diagrams.
- [ ] **Step 2: Draw a simple slingshot mark** for the favicon and the card, then run `npm run social-image` twice. Expected: the second run changes nothing.
- [ ] **Step 3: Run `npm run test:visual:update`** and open every baseline, on desktop and mobile in both themes. Fix layout problems and unreadable diagram labels before accepting them.
- [ ] **Step 4: Run `npm run test:visual`.** Expected: darwin and linux pass, with no axe violation.
- [ ] **Step 5: Commit** `test: add the site browser tests`.

### Task 8: Workflows, switches and docs

**Files:** Create the four workflows, `site/scripts/agent-docs/workflow.test.mts` and `docs/site.md`. Modify `.github/settings-names.json`, `.github/dependabot.yml`, `.github/workflows/actions.lock`, `release-please-config.json`, `package.json`, `tsconfig.scripts.json`, `docs/README.md`, `docs/build-code-release.md`, `CLAUDE.md`.

- [ ] **Step 1: Extend `workflow.test.mts` and run it.** Expected: FAIL. It asserts:

    - every job in `site-pages.yml`, `site-agent-checks.yml` and `site-monitor.yml` has the condition `vars.CI_SITE_DEPLOY_ENABLED == 'true'`, and the Pages jobs also require `github.ref == 'refs/heads/main'`
    - only the `deploy` job has `pages: write` and `id-token: write`, and only the monitor job has `issues: write`
    - `test-site.yml` has no such condition, and its path filters include `site/**`, `package.json`, `README.md`, `docs/setup.md`, `scripts/doc-includes.mts`, `packages/admin/README.md` and `packages/cli/README.md`

- [ ] **Step 2: Add the workflows** with Slingshot's URL and this repo's pinned SHAs where it already uses the action. `site-pages.yml` also deploys when `docs/setup.md` or `scripts/doc-includes.mts` changes, because the runbook is built from them.
- [ ] **Step 3: Register everything.** `CI_SITE_DEPLOY_ENABLED` as an optional variable in the registry and in the table of `docs/build-code-release.md`; `site` in the root package's `exclude-paths`; a Dependabot npm entry for `/site` copied from Zonekeeper's; the `site/scripts` tests in the root `test:scripts` and `typecheck:scripts`; then `npm run actions:lock`.
- [ ] **Step 4: Write `docs/site.md`** from Zonekeeper's, plus the diagrams, the screenshot, the includes and the publishing switch. Link it from `docs/README.md`, and add `site/` to the repo structure and a short note to `CLAUDE.md`.
- [ ] **Step 5: Run** `npm run test:scripts`, `npm run typecheck:scripts`, `npm run lint:workflows`, `npm run lint:workflows:security`, `npm run actions:lock:verify`, `node scripts/which-units.mts --check-paths` and `npm run typecheck`. Expected: all pass.
- [ ] **Step 6: Commit** `ci: add the site workflows, off by default`.

### Finish

- [ ] Run every check from Task 8 Step 5, plus `npm ci && npm run typecheck && npm test && npm run build && npm run test:visual` in `site/`.
- [ ] Run `node scripts/which-units.mts --base origin/main --head HEAD --title "docs: add the product site"`. Expected: no bump.
- [ ] Ask Andrew whether "the runbook is built from the setup guide" warrants an ADR. Write it only after a yes.
- [ ] Post the two checklists below as a comment on #38, because this plan is deleted at the merge. Open the PR with `related #38`, and confirm that the site workflows skip.

## After the merge: the trial

This is a one-time run by Andrew and an agent, in the Voitanos Cloudflare account, with a spare domain and a free GitHub organization for the fork. Before it starts, confirm that the account runs no `slingshot-admin` or `slingshot-redirect` Worker.

- [ ] Build `site/` and give `dist/llms.txt` to a fresh agent session outside this repo, because the live URL does not exist yet.
- [ ] Record whether the API alone enabled Actions on the fork, whether the tags reached it, whether the release gate passed without `force`, and whether `release-please` skipped.
- [ ] It passes when a link redirects and a browser visit shows in `get_stats` after the next 02:30 UTC run, with no help beyond the steps marked for the human.
- [ ] Fix every stall by PR, and repeat from the step that failed.
- [ ] Test an update when the next release ships. Then remove everything with the guide's removal list, which tests that list too.

## Launch, after #10, #11 and #12 are closed

- [ ] Merge a PR that removes pre-release and "no instance is bootstrapped" from `README.md`, and points the CLI package's `homepage` at the site.
- [ ] Turn on Pages with GitHub Actions as the source, set the custom domain, and add its DNS record and the `_index._agents.slingshot` record in the DNS repo.
- [ ] Set `CI_SITE_DEPLOY_ENABLED` to `true`, run `site-pages.yml`, and enforce HTTPS when the certificate is ready.
- [ ] Check the live page, `llms.txt` and both scans: afdocs grade A with content negotiation the only failure, and IsItAgentReady passing every check that Zonekeeper's site passes.
- [ ] Set the repo's website to the site, close #38, and unblock the article.
