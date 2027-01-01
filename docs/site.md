# The product site

The one-page product site for `slingshot.andrewconnell.com` lives in [`site/`](../site/). It is its own npm package, outside the root workspace: TypeScript, Vite, React 19, Tailwind CSS v4, Vitest and Playwright. The page is prerendered to static HTML at build time and hydrated in the browser, so it reads fully without JavaScript. Nothing under `site/` ships in a Worker or in the CLI, and nothing under it cuts a release.

GitHub Pages publishes the site, and visitors reach it through Cloudflare ([How the site is served](#how-the-site-is-served)). The workflows that publish, scan and watch it run only while the repository variable `CI_SITE_DEPLOY_ENABLED` is `true` ([Publishing switch](#publishing-switch)).

## Layout

| Path | What it is |
| --- | --- |
| `site/content/site.yml` | Metadata, links, the hero, the agent prompt, the screenshot and the footer. Also the robots.txt content signal (`contentSignal`), the document `llms.txt` copies blocks from (`includesFrom`) and the `analytics` block ([Analytics](#analytics)). |
| `site/content/sections/*.md` | The sections: `how-it-works.md`, `architecture.md`, `features.md`, `quick-start.md`. A missing file drops its section and its header link. |
| `site/content/llms.txt` | The agent runbook, served at `/llms.txt` with blocks of [`setup.md`](setup.md) filled in ([The runbook](#the-runbook)). |
| `site/content/diagrams/*.mmd` | The Mermaid sources of the diagrams ([Diagrams](#diagrams)). |
| `site/content/images/` | The drawn diagrams and the screenshot, copied to `dist/images/`. |
| `site/public/` | Files served as they are: `favicon.svg` and `social.png`. |
| `site/src/content/` | The typed content loader (`load.ts`), the section parser and the `SiteContent` types. |
| `site/src/components/` | The React components, one per section plus shared parts. No product text lives here. |
| `site/src/generate/` | The head tags (the analytics tag among them), JSON-LD, `index.md`, `robots.txt` and `sitemap.xml` generators. |
| `site/src/lib/` | Browser code: the theme, copying, and the analytics event dispatcher (`analytics.ts`). |
| `site/tools/` | Node tooling: `prerender.mts`, `serve.mts`, `diagrams.mts`, `screenshot.mts`, `social-image.mts`, `test-visual.mts`, `build-analytics-test.mts`, and `monitor.mts`, the live-site monitor. |
| `site/test/` | Vitest tests. `facts.test.ts` checks the site's claims against this repository, and `runbook.test.ts` checks the agent runbook. |
| `site/e2e/` | Playwright specs and the visual baselines. |
| `site/scripts/` | The agent-readiness and agent-docs scans that `site-agent-checks.yml` runs, and the tests for them and for the site workflows. |

## How the build works

`npm run build` in `site/` runs three steps:

1. `vite build` bundles the app into `site/dist/`. A Vite plugin in `vite.config.mts` runs the content loader and hands the result to the app as the `virtual:site-content` module, so the browser never parses YAML.
1. `vite build --ssr src/entry-server.tsx` builds the server renderer into `site/.build/ssr/`.
1. `node tools/prerender.mts` renders the app into `dist/index.html`, adds the head tags (canonical, Open Graph, Twitter card, the agent directive comment, the markdown and `llms.txt` links, JSON-LD) and the hidden agent links at the top of `<body>`, and writes `index.md`, `llms.txt`, `robots.txt` and `sitemap.xml`.

`index.md` is generated from the same content as the page, so the two cannot drift. The header version comes from the root `package.json` (`product.versionFrom` in `site.yml`). The header's **Support** link points to `product.sponsorUrl`; remove that line to drop the link.

The build reads these environment variables, and the analytics ids in [Analytics](#analytics):

| Variable | Effect |
| --- | --- |
| `SITE_VERSION` | replaces the version from `product.versionFrom`, such as `v0.0.0` for the visual tests |
| `SITE_ANALYTICS` | `on` emits the analytics whose ids are set; anything else emits none ([Analytics](#analytics)) |
| `SITE_DIST` | builds into another folder than `dist/`; the analytics test build uses `.build/analytics-dist` |

## Edit the content

The loader validates everything and fails the build with the file and the problem: a missing field, a wrong type, an unknown key, an unknown icon, a missing image, an unknown placeholder or a bad include.

- Strings in `site.yml`, the section files and `llms.txt` can use `{{url}}`, `{{repo}}`, `{{npm}}` and `{{version}}`. `{{marketplace}}` also exists, for a product with `software.marketplaceUrl`; it is not set here, so using it fails the build.
- Inline text accepts `code`, **bold** and `[links](https://example.com)`. Nothing else is parsed, and no HTML from the content is injected.
- A section file is YAML front matter (`title`, optional `navLabel` and `intro`) and a body. `how-it-works.md` and `features.md` use `## Title` blocks with one paragraph each; a feature sets its icon with `{icon=shield}` after the title. `quick-start.md` uses `1.` list items, each one paragraph with an optional fenced code block indented four spaces. `architecture.md` is front matter only.
- `how-it-works.md` and `architecture.md` name a diagram with `diagram` and describe it with `diagramAlt`. The architecture section requires one.
- `paths` in `quick-start.md` splits the setup section in two: the agent card first, headed by `paths.agent`, then the manual steps, headed by `paths.manual`. The card's text and prompt are the `agent` block of `site.yml`.
- Image widths and heights are read from the files. A light and dark pair must be the same size.
- After changing the product name, tagline or description, or the favicon, redraw the social card with `npm run social-image` and commit `public/social.png`. It is deterministic: the same inputs give the same bytes.

### The runbook

`content/llms.txt` copies its setup commands from the setup guide, so the two cannot disagree (ADR [0030](adrs/0030-the-agent-runbook-is-built-from-the-setup-guide.md)). [`setup.md`](setup.md) marks named blocks:

```markdown
<!-- include:start deploy -->
...
<!-- include:end deploy -->
```

A line that holds only `{{> deploy}}` in `llms.txt` is replaced with that block. [`scripts/doc-includes.mts`](../scripts/doc-includes.mts) reads and fills the blocks, and the build fails when:

- a marker or a reference is malformed, or a block is empty, nested, defined twice or not closed
- `llms.txt` names a block that does not exist, or leaves out one that does
- a link inside a block does not start with `https://`, because `llms.txt` is read away from the repository

To change a copied command, edit `setup.md`. The site is built from it, so a change to the guide also tests and deploys the site.

While the site is published, a merged guide change is live at once, but the runbook puts forks on the latest release. When a change describes something that is not released yet, merge the release PR promptly, or hold the guide change until the release (ADR [0031](adrs/0031-the-product-site-publishes-without-a-release-gate.md)).

### Diagrams

Each `content/diagrams/<name>.mmd` is drawn twice, as `content/images/diagram-<name>-light.svg` and `-dark.svg`. The page shows the drawing for its theme. `index.md` carries the Mermaid source and the `diagramAlt` text.

After changing a source, or a color in `src/index.css` that the diagrams use, run `npm run diagrams` in `site/` and commit the SVG files. Each one stores a hash of its source and theme, and `npm test` fails when a drawing is stale. The hash does not cover the Mermaid version, the font or `tools/diagrams.mts`, so redraw by hand after changing one of those.

### The screenshot

`content/images/stats-light.png` and `stats-dark.png` show the stats view that the admin Worker serves for the `get_stats` tool. `tools/screenshot.mts` loads the real view in a browser, acts as its MCP Apps host, and gives it made-up data for `go.example.com`.

1. Run `npm install` in the repository root, because the script builds the view first.
1. Run `npm run screenshot` in `site/`. It takes both images. The view uses the system's font, so never mix images from two machines.
1. If you changed the example data, update `screenshot.image.alt` in `site.yml`, which states numbers from it.
1. Look at both images, then commit them.

## Run it

From `site/`:

```bash
npm ci
npm run dev         # the dev server, with the same head tags as the build
npm run build       # dist/
npm run preview     # serve dist/ at http://127.0.0.1:4173/
npm run typecheck
npm test            # Vitest
npm run test:coverage
```

`npm run diagrams`, `npm run screenshot` and the macOS browser tests need Playwright's Chromium: `npx playwright install chromium`.

## Browser and visual tests

`npm run test:visual` builds `dist/` with the version pinned to `v0.0.0` (so a release changes no screenshot), then runs the Playwright suite twice in parallel: natively on macOS, and with Docker in the official `mcr.microsoft.com/playwright:v<version>-noble` container. The suite covers full-page screenshots on desktop (1280 × 720) and mobile (375 × 812) in both themes, the theme toggle and its stored pick, the pre-paint theme script, copy buttons, section links, the skip link, focus outlines, horizontal overflow, the screenshot and diagrams of each theme, the no-JavaScript page, hydration errors, the agent files, and an axe accessibility scan with no violations allowed.

The runner also builds the page with analytics on (`npm run build:analytics-test`: `SITE_ANALYTICS=on` and placeholder ids) into `.build/analytics-dist/`, which Playwright serves on a second port for `e2e/analytics.spec.ts` alone. That spec serves the page under its real host name, because the shared consent script runs nowhere else, and loads the live script from `www.andrewconnell.com`, so it needs a network. It answers the script's request for the visitor's state itself, replaces Ahrefs' `analytics.js` with a stub, and blocks everything else, so no test reports to an analytics account or the consent log. It covers a visitor who has not chosen, a yes and a no given here or on another site, the preferences link, the events, and a consent script that cannot load. No screenshot is taken from that build, so analytics never change a baseline.

| Script | Runs |
| --- | --- |
| `test:visual` | darwin and linux |
| `test:visual:darwin`, `test:visual:linux` | one platform |
| `test:visual:update`, `test:visual:darwin:update`, `test:visual:linux:update` | the same, rewriting the baselines |

The runner accepts `--no-build` and passes any other argument to `playwright test`, such as `-g "theme"` or `--update-snapshots=all`. Baselines live in `site/e2e/*.spec.ts-snapshots/` with a `-darwin` or `-linux` suffix; reports and results go to `site/.build/playwright/<platform>/`. A `--no-build` run must test a `dist/` built with `SITE_VERSION=v0.0.0`, or the header check fails, and needs `npm run build:analytics-test` run first, or the second server does not start.

To refresh the baselines after an intended visual change:

1. Run `npm run test:visual:update` in `site/`.
1. Look at the changed PNGs before you commit them.
1. Run `npm run test:visual` to confirm both platforms pass.

## How the site is served

```text
browser or agent -> Cloudflare -> shared Worker -> GitHub Pages
```

GitHub Pages holds the files, but it sends fixed response headers and ignores `Accept`. One Cloudflare Worker in front of all the `andrewconnell.com` project sites adds what is missing ([ADR 0034](adrs/0034-response-headers-come-from-a-shared-worker.md)). It is not in this repo, and a deploy of the site needs no Cloudflare token.

| Header | On | Value |
| --- | --- | --- |
| `Strict-Transport-Security`, `X-Content-Type-Options` | everything | one year; `nosniff`. Cloudflare sends these two for the whole domain. |
| `Content-Security-Policy-Report-Only` | pages | one policy for all the project sites, with a new nonce for each response. It becomes `Content-Security-Policy` once its reports are clean. |
| `X-Frame-Options` | pages | `DENY` |
| `Referrer-Policy` | pages and their markdown | `strict-origin-when-cross-origin` |
| `Link` | pages | the page's `index.md` and `/llms.txt` |
| `Vary` | pages and their markdown | `Accept` |
| `Cache-Control` | everything | `private, no-cache` for HTML, `max-age=600` for other files |

A client that prefers `text/markdown` gets the page's `index.md` at the page's own address. A page without one gets HTML.

### What a change to the site must take into account

- **Response headers** belong in the shared Worker. Do not add a `_headers` file or a `<meta>` policy: GitHub Pages ignores the first, and the second adds a policy on top of the Worker's.
- **A new third-party host**, for a script, a style, an image, a font, a frame or a call, needs a change to the shared policy first. Once the policy is enforced, the browser blocks a host that it does not list.
- **An inline script** needs nothing. The Worker puts the nonce on every `<script>` in the page.
- **Each page needs an `index.md` beside it.** The build writes it.
- **The custom domain** stays set in this repository's Pages settings. The Worker reads the site from GitHub Pages under that name.
- **A local preview** sends none of these headers.

### When the site breaks

| Problem | What to do |
| --- | --- |
| A page has the wrong content | It is the site. Fix it here and deploy. |
| The console shows a blocked resource | It is the policy. Have the host added to it, or the policy set back to report-only. |
| A header or the markdown is wrong, or several project sites fail at once | It is the Worker. Have its last change reverted. |

To take the site off Cloudflare, the owner of the domain sets its DNS record back to DNS only. Visitors then reach GitHub Pages directly, without the headers.

> [!WARNING]
> Check GitHub's own certificate for the site first. Browsers that have visited refuse the site for a year without a valid one, and GitHub may not renew it while the record goes through Cloudflare. When it is no longer valid, leave the record as it is and have the Worker fixed or taken out of the path instead.

This shows the dates of GitHub's certificate. The name is the one that GitHub Pages answers for:

```bash
echo | openssl s_client -connect andrewconnell.github.io:443 \
  -servername slingshot.andrewconnell.com 2>/dev/null |
  openssl x509 -noout -subject -enddate
```

## CI, deploy and scans

Four workflows test the site, deploy it, scan it and watch it. None of them is a required check. `release-please-config.json` excludes `site`, so a change there cuts no release.

### Publishing switch

`site-pages.yml`, `site-agent-checks.yml` and `site-monitor.yml` do nothing unless the repository variable `CI_SITE_DEPLOY_ENABLED` is `true`. Every job in them carries the condition, so with the variable unset each run ends as skipped, not failed, and the monitor opens no issue. A fork does not inherit the variable, so it does not publish the site. `test-site.yml` ignores the switch and always tests.

To publish the site:

1. In the repository's **Settings** > **Pages**, set the source to **GitHub Actions** and the custom domain to `slingshot.andrewconnell.com`.
1. Add the DNS record: a `CNAME` from that name to `<owner>.github.io`, not proxied through Cloudflare, so that GitHub can issue and renew the certificate. The record of `slingshot.andrewconnell.com` went through Cloudflare after its certificate was issued ([How the site is served](#how-the-site-is-served)).
1. Beside the `CNAME`, add the DNS-AID record `_index._agents.slingshot`, which lets an agent find the site from DNS. It is an SVCB record with the value `1 slingshot.andrewconnell.com. alpn="h2" port=443`. The [CLI's records](../packages/cli/README.md#agent-discovery-records) have other values because they are for a shortlink domain, not for this site.
1. Turn the switch on, then deploy. Setting the variable starts no run by itself.

   ```bash
   gh variable set CI_SITE_DEPLOY_ENABLED --body true
   gh workflow run site-pages.yml
   ```

1. When GitHub has issued the certificate, select **Enforce HTTPS** in the Pages settings. Until then the scan after the deploy can fail, and the daily monitor fails and opens an issue.

To stop deploys, scans and the monitor, set the variable to `false` or delete it. That does not take down a page that is already published: unpublish it in the Pages settings.

### Workflows

| Workflow | Runs on | Needs the switch | Jobs |
| --- | --- | --- | --- |
| `test-site.yml` | PRs and pushes to `main` that touch `site/` or a [file the site is checked against](#path-filters), and by hand | no | `unit`: `npm ci`, `typecheck`, `test` and `build` in `site/` on Node 24. `visual`: builds, runs `build:analytics-test`, then `npm run test:visual:linux -- --no-build` in the official Playwright container. |
| `site-pages.yml` | pushes to `main` that touch `site/` or a [file the site is built from](#path-filters), and by hand from `main` | yes | `build`: `typecheck` and `test`, then a build with `SITE_ANALYTICS=on` and the analytics ids, uploaded as the Pages artifact. `deploy`: publishes it to the `github-pages` environment. `agent-checks`: calls `site-agent-checks.yml` against the live site. |
| `site-agent-checks.yml` | Mondays 14:00 UTC, by hand (input `url`), and from `site-pages.yml` after each deploy | yes | `readiness`: the IsItAgentReady scan. `afdocs`: the afdocs scan. Each writes its markdown report to the job summary and uploads its raw JSON as an artifact. |
| `site-monitor.yml` | daily 13:17 UTC, and by hand | yes | `check`: runs `site/tools/monitor.mts --issue` against the live site ([Site monitor](#site-monitor)). |

`site/scripts/agent-docs/workflow.test.mts` checks the switch, the write permissions and the path filters of these workflows. It fails on a new `site-*.yml` that it does not cover, and on a job in any workflow, other than `deploy` in `site-pages.yml`, with `pages: write`.

### Path filters

`test-site.yml` is path-filtered, so it is not a required check: a required check that never reports leaves every other PR pending. `site-pages.yml` repeats the type-check and the unit tests before it deploys, so a site that fails them never reaches Pages.

| File outside `site/` | Why the site depends on it | `test-site.yml` | `site-pages.yml` |
| --- | --- | --- | --- |
| `package.json` | the page shows its version, so a release redeploys the site | yes | yes |
| `docs/setup.md`, `scripts/doc-includes.mts` | `llms.txt` is built from them | yes | yes |
| `packages/admin/README.md`, `packages/cli/README.md` | `facts.test.ts` checks tool names, commands and a heading against them | yes | no |
| `docs/site.md` | the analytics note links to a heading in it | yes | no |
| `CHANGELOG.md`, `LICENSE`, `SECURITY.md` | the page links to them, and `facts.test.ts` checks that they exist | yes | no |
| `README.md` | the page repeats its claims | yes | no |
| `.github/workflows/deploy-slingshot-admin.yml`, `.github/workflows/deploy-slingshot-redirect.yml` | the runbook names them and their `Deploy the Worker` step | yes | no |

When the site starts to link to or read another file, add that file to both `paths` lists in `test-site.yml`. When the build reads the file, also add it to `paths` in `site-pages.yml`, or a change to it does not redeploy the site. Add it to the lists in `workflow.test.mts` too.

### Pages deploy

- Only the `deploy` job can write. It gets `pages: write` and `id-token: write`, and every other job in the workflow keeps `contents: read`.
- The deploy has no release gate, unlike the Workers' deploys. The site is not part of the released product, so a merge to `main` publishes it at once (ADR [0031](adrs/0031-the-product-site-publishes-without-a-release-gate.md)).
- The `build` job installs without a dependency cache, so a poisoned cache cannot ship in the site.
- The concurrency group runs one deployment at a time and never cancels one in progress.
- The custom domain is a repository Pages setting, so `site/dist` carries no `CNAME` file.

The post-deploy scan is a final job in `site-pages.yml` that calls the reusable `site-agent-checks.yml`, not a `workflow_run` trigger. zizmor's `dangerous-triggers` audit reports every `workflow_run` workflow, and the reusable call scans only after a deployment the same run made, with read-only permissions.

### Visual baselines

CI checks only the `-linux.png` baselines. `test:visual:linux` runs Playwright in the same container image a laptop uses, so local and CI linux baselines agree. On a failure, the `playwright-linux` artifact holds the report and diffs from `site/.build/playwright/linux/`.

To refresh the linux baselines without Docker:

1. Run **Test site** from the Actions tab on your branch, with `update_snapshots` ticked.
1. Download the `visual-baselines-linux` artifact within a day. It holds only the baselines whose bytes changed, with their repo paths.
1. Unpack it over the repo root, review the diff, and commit it.

The run uses `--update-snapshots=all`, which also rewrites baselines carrying sub-threshold drift, so review every file before committing. The workflow never commits.

### Agent scans

The scans run from `site/scripts/` and need no install: curl and jq are on the runner, and `npx` fetches afdocs.

| Script | Scanner | Output |
| --- | --- | --- |
| `verify-agent-readiness.sh [URL]` | [IsItAgentReady](https://isitagentready.com/) | level, every check by category, and what the next level requires (`agent-readiness/report.jq`) |
| `verify-agent-friendly-docs.sh [URL] [afdocs flags]` | [afdocs](https://afdocs.dev/), pinned to 0.21.0 | grade, every check linked to the spec, section scores, failing pages and fixes (`agent-docs/report.jq`) |

Both default to the live site. `JSON_OUT=<file>` keeps the readiness JSON, and `OUT_DIR=<dir>` keeps the afdocs JSON, the page list and the uncapped failing-pages list. The afdocs page list is every URL in the target's `sitemap.xml`, tagged by section (`agent-docs/build-pages.mts`), cut to an evenly spaced 50 when the sitemap is longer. Pass `--sampling` or `--urls` to let afdocs choose pages instead.

```bash
npm --prefix site run verify:agent-readiness
npm --prefix site run verify:agent-docs -- https://slingshot.andrewconnell.com/ --sampling none
```

A failing check is a finding in the report, not a failed run. A scan fails only when it gets no usable result, such as no JSON from the scanner or no sitemap from the site.

The tests in `site/scripts/` run on `node --test`. The root `npm run test:scripts` runs them, and the root `npm run typecheck:scripts` type-checks them, so `test-scripts.yml` covers them on every PR. Upgrading afdocs is a deliberate change: `agent-docs/report.jq` reads its JSON shape.

### Site monitor

`site-monitor.yml` runs `site/tools/monitor.mts` once a day. It checks that:

- `/`, `llms.txt`, `index.md`, `robots.txt` and `sitemap.xml` each answer 200 directly, not through a redirect
- the page has the headers that the shared Worker adds, and answers with markdown when the request asks for it ([How the site is served](#how-the-site-is-served)). A site on another domain skips these two
- `http://` answers with a redirect to the same host on `https://`
- the certificate is trusted and expires more than 14 days out. Visitors get Cloudflare's certificate, not the one that GitHub Pages issues

Each check gets three attempts, 10 seconds apart. The report goes to the job summary. A failure fails the run and opens an issue titled "Product site check failed", labeled `type:bug`, or comments on the open one; the next passing run closes it with a comment. The job alone gets `issues: write`, and the workflow keeps `contents: read`.

The script uses Node built-ins only, so it runs straight from the checkout with no install. Its logic is in `site/tools/monitor/lib.mts`, tested by `site/test/monitor.test.ts` under `npm test`. Run it by hand, without touching the issue:

```bash
node site/tools/monitor.mts                     # the live site
node site/tools/monitor.mts https://example.com/
```

## Analytics

The deployed page uses the same analytics systems as `andrewconnell.com`, under the same rules:

| System | Follows the cookie choice | How the page loads it | Repository variable |
| --- | --- | --- | --- |
| Ahrefs Web Analytics | no, it stores nothing on the device | its tag in the static HTML | `AHREFS_ANALYTICS_ID` |
| Cloudflare Web Analytics | no, it stores nothing on the device | its tag in the static HTML | `CLOUDFLARE_WEB_ANALYTICS_TOKEN` |
| Google Analytics 4 | yes | the shared consent script | `GOOGLE_ANALYTICS_ID` |
| Microsoft Clarity | yes | the shared consent script | `MICROSOFT_CLARITY_ID` |
| Application Insights | only for its cookies; errors and events are sent either way | the shared consent script | `AZURE_APPINSIGHTS_CONNECTION_STRING` |

This section is about visits to the product site only. The clicks that your own Slingshot counts stay in your Cloudflare account.

### Consent

One script, `https://www.andrewconnell.com/shared/v1/consent.js`, handles consent (ADR [0033](adrs/0033-the-site-uses-the-shared-consent-script.md)). It shows the banner and the preferences, and loads Google Analytics 4, Clarity and Application Insights to match the visitor's choice. A choice made on any `andrewconnell.com` site counts on all of them.

- Analytics are on until the visitor says no. Before a choice, in every region, Google Analytics 4 and Clarity run and Application Insights sets its cookies, also while the banner shows.
- Visitors in the EU, EEA or UK, or whose region is unknown, see the banner until they choose. Elsewhere, the footer's Cookie Preferences link offers the same choice.
- A no turns Google Analytics 4 and Clarity off at once, and from the next page load they do not load and Application Insights sets no cookies.
- A reader signed in to `andrewconnell.com` whose account holds a newer yes than this device's no is asked again, in any region.
- The script runs only on `andrewconnell.com` sites it lists, so it does nothing in a local preview.
- When it cannot load, the systems it runs stay off, and the rest of the page is unaffected.

The footer note is `analytics.privacyNote` in `site.yml`; a blank line there starts its line of links. The script opens the preferences in place only for a link to exactly `https://www.andrewconnell.com/#cookie-preferences`.

### When the page carries analytics

Only a build with `SITE_ANALYTICS=on` and at least one id emits anything, and each unset id leaves its system off. The placeholder `REPLACE_THIS` counts as unset. `site-pages.yml` is the only build that sets them, and only in `andrewconnell/slingshot`, so a fork reports nothing. A local build, `npm run dev`, the unit tests and the visual baselines carry no analytics.

The ids are public, since they ship in the page, but they stay out of the repository. A malformed one fails the deploy with the variable's name. The loader checks the `analytics` block of `site.yml` on every build. The footer note, and the same text at the end of `index.md`, appear only when analytics are on.

To turn a system off, delete its variable and run **Deploy site to Pages** by hand:

```bash
gh variable delete MICROSOFT_CLARITY_ID
gh workflow run site-pages.yml
```

### What Ahrefs collects on its own

The [Ahrefs documentation](https://docs.ahrefs.com/en/web-analytics/docs/introduction) lists what the script collects.

- **Visitors:** Ahrefs counts them with a hash of the IP address, the user agent and a salt that it replaces every 24 hours. It says that it does not store the IP address.
- **Link clicks:** the script [tracks clicks on links by itself](https://docs.ahrefs.com/en/web-analytics/docs/tracked-events), in addition to the events that the page sends.

### Events

Every event goes through `trackEvent(name, props)` in `site/src/lib/analytics.ts`, which sends it to Ahrefs as `AhrefsAnalytics.sendEvent(name, { props })`, and to the consent script by pushing `[name, props]` onto `window.acSiteEvents`. The script passes it to Application Insights always, and to Google Analytics 4 and Clarity only while analytics are allowed. Google Analytics 4 shows the names with `_` in place of `/`, and Clarity gets the name alone. `trackEvent` never throws, and with no sink configured it does nothing. Ahrefs drops events sent before its script loads; the consent script's wait in the array. Properties are fixed values the code chooses, never text a visitor typed.

| Event | Properties | When |
| --- | --- | --- |
| `site/copy_agent_prompt` | none | the agent prompt copies, from the hero or from the setup section |
| `site/open_llms_txt` | none | a click on any link to this site's `llms.txt` |
| `site/outbound_click` | `host`, such as `github.com`; `target` (`github`, `marketplace`, `npm`) | a click on a link to GitHub, the GitHub Marketplace or npm; other outbound links send nothing |
| `site/theme_toggle` | `theme` (`light`, `dark`), the theme picked | the header theme toggle |

The code also has `site/copy_install_command` and `site/copy_workflow_line`, for a hero with an install command or a workflow line. This site's hero has neither.

A copy sends its event only when the copy worked. One delegated listener catches link clicks, primary and middle clicks both.

## Copy the site to another project

1. Copy `site/` without `node_modules/`, `dist/` and `.build/`, and copy `scripts/doc-includes.mts`, which the loader imports.
1. Replace `content/` and `public/favicon.svg`: `site.yml`, the section files, `llms.txt`, the diagrams and the images. Point `product.versionFrom` at the project's `package.json`, or set `product.version`. Point `includesFrom` at a document with marked blocks, or remove it.
1. Replace `test/facts.test.ts` and `test/runbook.test.ts` with checks against the new project, or delete them. Update the product text that the other tests and the specs in `e2e/` expect.
1. Replace or delete `tools/screenshot.mts`, which draws this product's stats view, and its npm script.
1. Run `npm run diagrams`, `npm run social-image`, `npm test` and `npm run test:visual:update`, then review the new baselines.
1. Copy the four workflows. Change the repository name in the `SITE_ANALYTICS` line of `site-pages.yml`, or the site gets no analytics. Change the URL in the workflows, in `DEFAULT_URL` in `tools/monitor/lib.mts`, and in the two scan scripts in `scripts/`. Update the path filters, and the lists in `scripts/agent-docs/workflow.test.mts` that check them.
1. Register the site in the project:
    - the variable `CI_SITE_DEPLOY_ENABLED`, unset until launch, and its entry in `.github/settings-names.json` when the project has that registry
    - `site` in `exclude-paths` in `release-please-config.json`, so that a site change cuts no release
    - an npm entry for `/site` in `.github/dependabot.yml`
    - `site/scripts/agent-readiness/*.test.mts` and `site/scripts/agent-docs/*.test.mts` in the root `test:scripts` script, and `js-yaml` in the root `devDependencies`, which `workflow.test.mts` imports
    - `site/scripts/**/*.mts` in `include` in `tsconfig.scripts.json`, which the root `typecheck:scripts` script uses
    - the workflows in `.github/workflows/actions.lock`: run `npm run actions:lock`, and never edit the file by hand
1. Replace or remove the `analytics` block in `site.yml`. The consent script runs only on sites it lists under `andrewconnell.com`. On any other domain, leave the Google Analytics, Clarity and Application Insights variables unset, and write a `privacyNote` that fits what runs.
