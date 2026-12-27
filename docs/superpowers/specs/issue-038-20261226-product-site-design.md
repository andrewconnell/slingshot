# Product site at slingshot.andrewconnell.com

- Issue: [#38](https://github.com/andrewconnell/slingshot/issues/38)
- Status: Accepted
- Date: 2026-12-26

## Intent

Slingshot is meant for anyone to run on their own Cloudflare account. Nothing outside the repo explains what it is, and its setup is hard: OAuth apps, a dozen secrets and several dashboard steps. The site explains Slingshot to people and agents, and makes setup something you hand to an agent.

The pitch, from Andrew: check the docs for the step-by-step, but if you do it agentically, it does everything.

## Goals

- One page that shows what Slingshot is, how a redirect works and how the parts fit together, with diagrams.
- Two setup paths, side by side: the step-by-step docs, and one prompt for your agent.
- An agent runbook at `/llms.txt` that takes an agent from nothing to a working shortlink on the reader's own domain.
- One source for the setup steps, so the docs and the runbook cannot disagree.
- The same agent-friendliness as `zonekeeper.andrewconnell.com`: afdocs grade A with content negotiation the only failure, and IsItAgentReady passing every check a static Pages site can pass.

## Non-goals

- A multi-page docs site. The detailed docs stay in the repo.
- A live demo instance.
- Content negotiation, custom headers or a site MCP server. GitHub Pages cannot do them. A reader's own Slingshot instance has the MCP server.
- Writing the launch article. It is tracked outside this repo and publishes after the site.

## Anti-goals

The site fails, even if it is live, if:

- the runbook stalls or leaves a broken instance for someone starting from nothing
- an agent asks for a secret in the chat, or prints one
- it promises the agent does something a person has to do
- it shows any operator's domains, account ids or other instance values
- it goes live before the cutovers are done

## Constraints

- **Launch gate.** The site is not published until #10, #11 and #12 are closed. By then Slingshot serves real traffic, so neither the site nor the README says pre-release. Changed on 2026-12-27: Andrew approved the launch with #11 and #12 open, because #10 moved the busiest domain to Slingshot and the site does not depend on the other cutovers.
- **No instance values.** Every example uses `example.com`: `links.example.com` is the admin hostname and `go.example.com` the shortlink domain. The page has no "Used on" section.
- **DNS lives elsewhere.** The records for `slingshot.andrewconnell.com` are managed in the maintainer's own DNS repo.
- **No release impact.** `site` is in the root package's `exclude-paths`, and site-only PRs use a type that does not bump, such as `docs:`.
- **Repo rules hold.** TypeScript only, SHA-pinned actions, the actions lockfile, zizmor, least-privilege jobs, and registered setting names.

## Product work this needs

Andrew approved both on 2026-12-26. Each has its own issue and PR, and must be released before the runbook can be tried.

- **[#39](https://github.com/andrewconnell/slingshot/issues/39): `slingshot login`.** A browser sign-in for the CLI, so the first API token never passes through the chat.
- **[#40](https://github.com/andrewconnell/slingshot/issues/40): one sign-in provider is enough.** GitHub or Microsoft, not both. The runbook's default path uses GitHub only.

## Approaches

1. **One page from the shared template, on GitHub Pages. Chosen by Andrew.** The same design, tests and workflows as the two sibling sites. The detail stays in the repo, so there is one copy to maintain. Cost: the page has room for two diagrams and a short setup section, not full docs.
1. **A small multi-page docs site.** More room, but the template has no navigation or routing, and the pages would repeat docs that already live in the repo.

Hosting on a Cloudflare Worker would add content negotiation and headers. It was set aside because the site is meant to follow the same pattern as its siblings.

## The page

Top to bottom:

1. **Header:** name, version from the root `package.json`, section links, GitHub, theme toggle.
1. **Hero:** tagline "Shortlinks you own, run by your agents.", a two-sentence description, buttons for the setup guide, the agent runbook and GitHub, and the agent prompt in the copy chip. There is no terminal command, because there is no one-line install.
1. **Screenshot:** the stats chart MCP App, in light and dark, with example data. It shows the "no dashboard, your agent is the interface" idea faster than text.
1. **How it works:** the redirect diagram, then three or four short steps.
1. **Architecture:** the architecture diagram and a sentence or two on why there are two Workers.
1. **Features:** six cards. MCP first; your data in your account; case-sensitive slugs and multiple domains; dry-run plans before bulk changes; agents can discover it from a domain alone; import from short.io with verification.
1. **Set it up:** two paths. "Give it to your agent" has the prompt and comes first. "Do it yourself" is a short outline that links to `docs/setup.md`.
1. **Footer:** the same links as the sibling sites, minus the Marketplace.

The agent prompt:

```text
Read https://slingshot.andrewconnell.com/llms.txt and follow it to set up Slingshot on my Cloudflare account, with go.example.com as my shortlink domain.
```

The agent copy, which keeps the pitch and stays true:

> Follow the docs step by step, or hand your agent one prompt and let it do everything. It stops only for what has to be you: signing in, creating the sign-in app and tokens, entering secrets, and a few steps in the Cloudflare dashboard and your terminal.

Copy other than the pitch is a draft; the builder can improve it.

## Diagrams

Mermaid source files live in `site/content/diagrams/`: `redirect.mmd` and `architecture.mmd`.

- `npm run diagrams` renders each to a light and a dark SVG in the site's colors, using the Playwright browser the template already has. The SVGs are committed, like `social.png`, so the Pages build needs no browser.
- A unit test fails when a committed SVG does not match its source, by comparing a hash of the source and theme stored in the SVG.
- The page shows the SVG with alt text that describes the flow. `index.md` carries the Mermaid source in a `mermaid` block, so agents read the diagram as text and GitHub-style viewers draw it.
- On a phone, a diagram must stay readable without the page scrolling sideways. Prefer top-to-bottom layouts.

What they show:

- **Redirect:** a visitor opens `go.example.com/launch`; the redirect Worker looks in KV; on a miss it reads D1 and writes KV; it answers with the redirect and records the click in Analytics Engine.
- **Architecture:** agents, the CLI and scripts reach the admin Worker (MCP, REST API, OAuth sign-in, crons), which writes D1 and KV and rolls clicks up from Analytics Engine into D1. The redirect Worker serves visitors and holds no sign-in code.

## Setup docs and the runbook

### One source

A new `docs/setup.md` becomes the step-by-step guide. It takes over "Deploy your instance" from `packages/admin/README.md`, which then links to it, and it adds what is missing today: forking, first sign-in, connecting an MCP client, attaching a shortlink domain, creating a first link, and updating.

`site/content/llms.txt` is the agent's version. It is written for an agent, but every command block and every table of settings or permissions comes from `docs/setup.md`. Those blocks sit between named markers in `docs/setup.md`, and the site build copies them into `llms.txt`. An unknown or unused marker fails the build. The prose around them differs on purpose: the runbook adds scope, secret handling, checks and stop points.

### Who does what

| Step | Agent | Person |
| --- | --- | --- |
| Agree on the domains, the Cloudflare account and the cost | asks and records | decides |
| Check Node.js, `gh` and `wrangler` | runs the checks | signs in to each when asked |
| Fork the repo and start `main` at the latest release | does it | approves |
| Enable Actions on the fork | does it if the API allows it (to be proven) | otherwise clicks the button GitHub shows |
| Create the D1 database and two KV namespaces | does it with `wrangler` | |
| Create the GitHub OAuth app (default provider) | gives the exact values and link | creates it; GitHub has no API for this |
| Or create a Microsoft Entra app instead | does it with `az` when it is signed in, without a client secret | otherwise creates it from exact values; creates the client secret either way |
| Create the three Cloudflare tokens: deploy, analytics, and the operator's own for `domain attach` | gives the exact permissions for each | creates them |
| Set the ids, hostname and allow-list as GitHub secrets | does it | |
| Set tokens and client secrets as GitHub secrets | gives the `gh secret set` commands, then checks names only | runs them in their own terminal |
| Deploy the admin Worker, then the redirect Worker | runs the workflows and reads the results | |
| Attach the admin hostname and add the rate limiting rule | gives exact values, then checks the hostname answers | does it in the dashboard |
| Connect the MCP server | adds it to the client | signs in through the browser |
| Add the shortlink domain and attach it | adds it through MCP | runs `slingshot login`, then `slingshot domain attach` with the operator's Cloudflare token |
| Create a first link and check it redirects | does it | |

The allow-list takes `github:<numeric user id>`, which the agent can read with `gh api user --jq .id`. Setting it before the first deploy removes the placeholder, the refused sign-in and the second deploy from the common path. The placeholder path stays in the docs for people who sign in with Microsoft.

### Runbook rules

- Never ask for a token or secret in the chat, and never print, log or commit one.
- State the cost first: the design assumes the Workers Paid plan. Link to Cloudflare's pricing instead of repeating numbers that go stale.
- After each step, run a read-only check and state the result it must give. On anything else, stop and report.
- Before changing anything outside the fork, say what will change. Never replace existing DNS records or attach a hostname already in use without explicit approval.
- Be safe to run again: check for each resource before creating it.
- End with a working link, a summary of what was created, and how to update and how to remove it all.

### Forks run releases

A fork deploys a release, never unreleased work. The agent forks with all tags, points the fork's `main` at the latest `slingshot@x.y.z` tag, and dispatches the deploys. The release gate then passes on its own rules, with no `force`. To update, fetch the upstream tags, fast-forward `main` to the newer release, and push both; the version change triggers the deploys. An operator who commits their own changes to `main` leaves this path, and the docs say so. Pushing workflow files needs the `workflow` scope on the `gh` token.

### Clicks appear the next day

Stats come from the nightly roll-up, and only human visits count, so an agent using `curl` never sees a click. The runbook ends when the link redirects. It asks the person to open the link in a browser, and says the click shows up after the next 02:30 UTC run.

### Trying it once

This is a one-time trial before launch, not an automated test. The maintainer's own install does not cover it: it runs from the main repo rather than a fork, and it predates `slingshot login`, the single-provider setup and the runbook itself.

An agent with no knowledge of this repo follows the runbook on a fresh fork. It passes when a link redirects, and a browser visit shows in `get_stats` after the next nightly run, with no help beyond the steps marked for the person. Every place it stalls becomes a fix to the docs, the runbook or the product. After a fix, repeat only from the step that failed, unless the fix changes earlier steps. Delete the test resources afterwards.

The trial must use a Cloudflare account that does not run Slingshot, because the Worker names are fixed and a second install in the same account would replace the first. The fork can live in a free GitHub organization.

Known risks to check first, because no fork has been deployed:

- GitHub disables workflows on a new fork until someone enables them.
- The release gate fails when the fork has no release tag, so the fork and update steps must carry tags.
- `release-please.yml` had no fork guard, so it would fail on every push to a fork's `main`. Its job now runs only when `CI_RELEASE_PLEASE_APP_CLIENT_ID` is set. This repo already has that variable and forks do not, so no new switch is needed.
- The repo's own rule blocks local deploys, so the runbook must deploy through Actions.

## Agent-friendly output

Same as the siblings: `index.md` with `<link rel="alternate" type="text/markdown">`, `<link rel="describedby">` for `llms.txt`, the agent directive comment and hidden agent links, `robots.txt` with the same content signals (`search=yes, ai-input=yes, ai-train=no`), `sitemap.xml`, JSON-LD (`SoftwareApplication`, `WebSite`, `WebPage`, `Person`), Open Graph and Twitter tags, a social image, and a DNS-AID `_index._agents.slingshot` record.

## Build and workflows

- Start from the `site/` in `andrewconnell/purge-or-keep`, the newer copy of the template. Take `site-pages.yml`, `site-agent-checks.yml`, `site-monitor.yml`, the `agent-docs/workflow.test.mts` test and `docs/site.md` from `andrewconnell/zonekeeper`. Take `test-site.yml` from whichever is newer.
- Template changes: the diagrams, an architecture section, the two-path setup section, and the `docs/setup.md` includes. Keep each one general, so the sibling sites can adopt it.
- `site/` is its own npm package, outside the root workspace. Dependabot gets an entry for it.
- **Publishing switch:** the Pages deploy, the scheduled scans and the monitor run only when the variable `CI_SITE_DEPLOY_ENABLED` is `true`. The site can then merge and be tested without going live, and forks never publish it.
- `facts.test.ts` checks the page against the repo: every linked file and heading exists, tool and feature claims match the docs, and no real shortlink domain appears.
- Analytics: the same cookieless Ahrefs setup as the siblings.

## Order of work

1. The product work: #39 and #40.
1. `docs/setup.md` and the fork fixes already known.
1. The site, the runbook, tests and workflows, merged with publishing off.
1. The trial, and the fixes it turns up.
1. The cutovers: #10, #11, #12. They do not depend on this work and can happen at any time.
1. Launch: remove pre-release from the README, turn on Pages and `CI_SITE_DEPLOY_ENABLED`, add DNS and the custom domain, enforce HTTPS, run the agent scans, and set the repo's website and the CLI package's `homepage`.

The setup docs and the site are separate PRs.

## Left to the builder

Component structure, the include marker syntax, Mermaid theming, final copy other than the pitch, card icons, and test layout.
