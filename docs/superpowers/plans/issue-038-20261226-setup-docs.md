# Setup Docs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `docs/setup.md` takes a person from nothing to a working shortlink on a fork, and its commands and tables are marked so the site's agent runbook can copy them.

**Architecture:** One markdown guide with named include blocks, one small parser in `scripts/` that both the repo guards and the site build use, and one condition that keeps release-please from running on forks. No Worker or CLI code changes.

**Tech Stack:** Markdown, TypeScript `.mts` on Node type stripping, `node --test`, GitHub Actions.

**Spec:** [`docs/superpowers/specs/issue-038-20261226-product-site-design.md`](../specs/issue-038-20261226-product-site-design.md), sections "Setup docs and the runbook" and "Forks run releases".

## Global Constraints

- Start only after #39 and #40 are merged and released. Rebase on `main`, then check every command and message below against what they shipped. The shipped behavior wins.
- Examples use `links.example.com` (admin) and `go.example.com` (shortlinks). No real hostname, account id or resource id.
- A secret is entered at the `gh secret set <NAME>` prompt. Never `--body` for a secret, never a secret in a command line or in the chat.
- No command uses `--remote` or starts with `--remote-`. The repo's `.claude/settings.json` denies any command line containing ` --remote`, and forks inherit it.
- No `wrangler deploy`, no `wrangler secret`, and no `force` input. Deploys run through Actions.
- Prose is one unwrapped line per paragraph. Ordered lists use `1.` for every item.
- PR title: `docs: add a step-by-step setup guide`. It must not bump the version.

## Changes from the design

- **The fork guard needs no new variable.** The release-please job runs only when `CI_RELEASE_PLEASE_APP_CLIENT_ID` is set. This repo already has it and forks do not, so there is nothing to set before the merge and no window in which releases stop.
- **The runbook moves to the site PR.** It is `site/content/llms.txt`, and the code that fills its includes belongs to the site build. This PR delivers everything it includes.

## Review Focus

- `gh` in a new fork clone targets upstream by default, so secrets would be set on the wrong repo: the guide sets the default repo to the fork and checks it before any `gh secret`, `gh variable` or `gh workflow` command. Pinned in Task 3.
- The fork already exists and has the person's own commits: the guide must not reset `main` over them. Pinned in Task 3.
- The fork has no release tags, so the release gate fails the deploy: tags are pushed at setup and on every update. Pinned in Task 3.
- An include block holds a relative link, which breaks once copied to another site: the parser refuses it. Pinned in Task 2.
- A secret is added to the product and not to the guide: the guard compares the guide's table with `.github/settings-names.json`. Pinned in Task 3.

## Files

| File | Responsibility |
| --- | --- |
| `.github/workflows/release-please.yml` | gains the job condition |
| `scripts/release-please-fork-guard.test.mts` | pins that condition |
| `scripts/doc-includes.mts`, `scripts/doc-includes.test.mts` | the include parser |
| `docs/setup.md` | the guide |
| `scripts/setup-doc.test.mts` | checks the guide against the repo |
| `packages/admin/README.md`, `packages/redirect/README.md`, `docs/README.md`, `docs/build-code-release.md`, `docs/log-export-azure-monitor.md`, `README.md` | link to the guide |

---

### Task 1: release-please does not run on forks

**Files:** Modify `.github/workflows/release-please.yml`, `docs/build-code-release.md`. Create `scripts/release-please-fork-guard.test.mts`.

- [ ] **Step 1: Write the failing test.** Load the workflow with `js-yaml`, as `scripts/actions-lock-local-deps.test.mts` does.

```ts
test('release-please runs only where its App is configured', () => {
  assert.equal(workflow.jobs['release-please'].if, "vars.CI_RELEASE_PLEASE_APP_CLIENT_ID != ''");
});
```

- [ ] **Step 2: Run it.** `node --test scripts/release-please-fork-guard.test.mts`. Expected: FAIL, actual `undefined`.
- [ ] **Step 3: Add that `if:` to the job**, with a comment that forks have no release-please App, so the job skips there instead of failing on every push.
- [ ] **Step 4: Say it in `docs/build-code-release.md`**, beside the existing description of `CI_RELEASE_PLEASE_APP_CLIENT_ID`: deleting the variable turns releases off without an error.
- [ ] **Step 5: Run** `npm run test:scripts`, `npm run lint:workflows`, `npm run lint:workflows:security`. Expected: all pass. Confirm `gh variable list` still shows the variable.
- [ ] **Step 6: Commit** `ci: skip release-please on forks`, with `related #38`.

### Task 2: The include parser

**Files:** Create `scripts/doc-includes.mts`, `scripts/doc-includes.test.mts`.

**Interfaces:**
- Produces: `readIncludes(markdown: string, file: string): Map<string, string>`, which returns each block dedented and trimmed; and `fillIncludes(text: string, file: string, blocks: ReadonlyMap<string, string>): string`. The site build uses both.
- Block syntax, each marker alone on its line and possibly indented inside a list item: `<!-- include:start NAME -->` and `<!-- include:end NAME -->`. `NAME` matches `[a-z][a-z0-9-]*`.
- Reference syntax, alone on its line: `{{> NAME}}`.

- [ ] **Step 1: Write the failing tests.** Every error is an `Error` whose message starts with `<file>:` and names the block.

| Test | Asserts |
| --- | --- |
| `reads a block` | the content between the markers, without the markers or the blank lines around it |
| `dedents a block inside a list item` | a fence indented four spaces comes back at column 0, and deeper indentation inside it is kept |
| `refuses broken markers` | a start without an end, an end without a start, a nested start, a duplicate name and an empty block each throw |
| `refuses a relative link` | `[a](../x.md)` and `[a](#x)` throw; `https://` links pass; link-shaped text inside a code fence passes |
| `fills references` | `{{> fork}}` becomes the block, and `$&` or `{{version}}` inside the block is copied literally |
| `refuses an unknown reference` | `{{> nope}}` throws |
| `refuses an unused block` | a block that no reference names throws |
| `allows a block to be used twice` | both references are filled |

- [ ] **Step 2: Run them.** `node --test scripts/doc-includes.test.mts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement both functions.** Work line by line and track code fences. Use no Node imports, so any build can load the module.
- [ ] **Step 4: Run the tests and `npm run typecheck:scripts`.** Expected: pass.
- [ ] **Step 5: Commit** `test: add named include blocks for docs`, with `related #38`.

### Task 3: The setup guide

**Files:** Create `docs/setup.md`, `scripts/setup-doc.test.mts`. Modify the six linking files in the table above.

**Interfaces:**
- Consumes: `readIncludes` from Task 2.
- Produces: the include blocks below. The site's runbook uses every one, by these names.

| Block | Holds |
| --- | --- |
| `prerequisites` | `node --version`, `npm --version`, `gh auth status` |
| `fork` | fork, clone, set the default repo and install, which provides `wrangler` |
| `start-at-release` | point `main` at the latest release and push the tags |
| `enable-actions` | turn Actions on through the API, then list the workflow states |
| `cloudflare-resources` | `npx wrangler whoami`, then list, then create, the D1 database and both KV namespaces |
| `github-app` | table: application name, homepage URL, callback URL |
| `microsoft-app` | table: account types, redirect URI; and the `az` commands |
| `tokens` | table: each of the three Cloudflare tokens, its exact permissions and where it is used |
| `secrets` | table: every GitHub secret, its value, and whether it is required |
| `set-ids` | the `gh secret set` commands for ids, hostname and allow-list, piped from stdin |
| `set-secrets` | the prompting `gh secret set` commands a person runs, then `gh secret list` |
| `deploy` | the variable and both workflow runs |
| `rate-limit` | the expression and the thresholds table |
| `connect` | the MCP client command |
| `attach-domain` | `slingshot login` and `slingshot domain attach` |
| `check-link` | the `curl` check of the first link |
| `update` | move the fork to the newest release |

- [ ] **Step 1: Write the failing guard** `scripts/setup-doc.test.mts`.

| Test | Asserts |
| --- | --- |
| `has the runbook's blocks` | the block names equal the list above, in order |
| `lists every deploy secret` | the names in the `secrets` table equal the registry's `kind: "secret"` entries whose names start with `CLOUDFLARE_` or `OAUTH_`, except `CLOUDFLARE_WORKER_REDIRECT_VERIFY_HOSTNAME`, which is for cutovers only; the rows marked optional are the registry's optional ones |
| `targets the fork before it sets anything` | the `fork` block contains `gh repo set-default`, and no `gh secret`, `gh variable` or `gh workflow` command appears before it |
| `carries the release tags` | `start-at-release` and `update` both push `refs/tags/slingshot@*` |
| `does not overwrite someone's commits` | in `start-at-release`, `git reset` runs only when `git log --oneline upstream/main..origin/main` is empty, joined to it with `&&`; `update` uses `git merge --ff-only` and no `--force` |
| `holds no forbidden command` | no code block contains ` --remote`, `wrangler deploy`, `wrangler secret`, `force=true`, or `gh secret set` with `--body` or `-b` |
| `uses example hostnames` | every URL and hostname is on `example.com` or on `github.com`, `cloudflare.com`, `microsoft.com` or `npmjs.com` |

- [ ] **Step 2: Run it.** Expected: FAIL, `docs/setup.md` not found.
- [ ] **Step 3: Write `docs/setup.md`** with the `andrewconnell-core:repo-docs` skill. Open with what the reader ends up with, the cost (Workers Paid is assumed; link to Cloudflare's pricing and quote no numbers) and that the shortlink domain's zone must be in the same Cloudflare account. Then these sections:

    1. **Before you start:** the tools and sign-ins, `gh auth refresh -s workflow`, and which account. When `wrangler whoami` lists several accounts, set `CLOUDFLARE_ACCOUNT_ID` for every `wrangler` command.
    1. **Fork the repo:** the `fork`, `start-at-release` and `enable-actions` blocks.
    1. **Create the Cloudflare resources.**
    1. **Create the sign-in app:** GitHub by default; Microsoft in its own subsection. One provider is enough (#40).
    1. **Create the tokens.**
    1. **Set the secrets.**
    1. **Deploy:** admin first, because it applies the D1 migrations, then redirect.
    1. **Attach the admin hostname and rate-limit it:** both in the dashboard, with the reasons that "Deploy your instance" gives today.
    1. **Connect your MCP client.**
    1. **Add a shortlink domain:** `create_domain` over MCP, then `slingshot domain attach`.
    1. **Create your first link,** and why its click appears only after the next 02:30 UTC run.
    1. **Update,** **Export logs** (optional) and **Remove it all**. Removal lists what to delete: both Workers and their custom domains, the D1 database, both KV namespaces, the rate limiting rule, three DNS-AID records per shortlink domain, the three tokens, the OAuth app and the fork.

    These commands are fixed. `<owner>` is the account or organization that holds the fork:

    ```bash
    # fork (add --org <owner> to fork into an organization)
    gh repo fork andrewconnell/slingshot --clone
    cd slingshot
    gh repo set-default <owner>/slingshot
    gh repo set-default --view
    npm ci

    # start-at-release: the test stops the reset when the fork has its own commits
    git fetch upstream --tags
    test -z "$(git log --oneline upstream/main..origin/main)" &&
      git reset --hard "$(gh release view --repo andrewconnell/slingshot --json tagName --jq .tagName)" &&
      git push --force-with-lease origin main
    git push origin 'refs/tags/slingshot@*:refs/tags/slingshot@*'

    # enable-actions
    gh api -X PUT repos/<owner>/slingshot/actions/permissions -F enabled=true -f allowed_actions=all
    gh api repos/<owner>/slingshot/actions/workflows --jq '.workflows[] | "\(.state) \(.path)"'

    # cloudflare-resources
    npx wrangler whoami
    npx wrangler d1 list
    npx wrangler kv namespace list
    npx wrangler d1 create slingshot
    npx wrangler kv namespace create slingshot-links
    npx wrangler kv namespace create slingshot-oauth

    # set-ids, one line per id
    printf %s '<database id>' | gh secret set CLOUDFLARE_D1_DATABASE_ID
    printf %s "github:$(gh api user --jq .id)" | gh secret set CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES

    # deploy
    gh variable set CI_DEPLOY_ENABLED --body true
    gh workflow run deploy-slingshot-admin.yml
    gh workflow run deploy-slingshot-redirect.yml

    # connect
    claude mcp add --transport http slingshot https://links.example.com/mcp

    # attach-domain: read -rs keeps the token out of the shell history
    npm install -g @andrewconnell/slingshot-cli
    slingshot login --api-url https://links.example.com
    read -rs CLOUDFLARE_API_TOKEN && export CLOUDFLARE_API_TOKEN
    export CLOUDFLARE_ACCOUNT_ID=<account id> SLINGSHOT_API_URL=https://links.example.com
    slingshot domain attach go.example.com --dry-run
    slingshot domain attach go.example.com

    # update
    git fetch upstream --tags
    git switch main
    git merge --ff-only "$(gh release view --repo andrewconnell/slingshot --json tagName --jq .tagName)"
    git push origin 'refs/tags/slingshot@*:refs/tags/slingshot@*'
    git push origin main
    ```

    Around them, the guide says:

    - Create a resource only when the list does not show it.
    - If the reset does not run, stop: the fork's `main` has commits of its own, and the reset would drop them.
    - If a workflow is not `active` after the API call, open the fork's **Actions** tab and click the button that enables workflows. GitHub does not document whether the API is enough for a fork.
    - Wait for the admin deploy to finish before starting the redirect deploy. After each, `gh run list --workflow <file> --limit 1` must show `success`, and the job must not say it was skipped.
    - Your own commits on `main` make the update's fast-forward fail. From then on you merge releases yourself.
    - People who sign in with Microsoft use the placeholder allow-list, read their key on the refusal page, update the secret and deploy again. Move that text here from the admin README.

- [ ] **Step 4: Check each flag against its tool.** Run `--help` for `gh repo fork`, `gh repo set-default`, `wrangler d1 create`, `wrangler kv namespace create`, `az ad app create` and `slingshot domain attach`. Create nothing. The `az` commands look for an existing app with `az ad app list --display-name Slingshot` first.
- [ ] **Step 5: Rehearse the git blocks on local bare clones** in the scratchpad: one as upstream, one as the fork. Start at the previous release, run `update`, add a commit to the fork's `main` and confirm that `start-at-release` no longer resets, and run `node scripts/which-units.mts --pending --unit .` after the first two. Expected: `"pending":false` both times, and exit 2 when the tags are deleted.
- [ ] **Step 6: Point the other docs at the guide.** In `packages/admin/README.md`, keep the "Deploy your instance" heading, so existing links and ADR 0013 still resolve. Under it, keep the paragraph about the Worker's only token and the closing paragraph on what the workflow uploads, and link to `docs/setup.md` for the steps. Move the rest. Repoint the references in `packages/redirect/README.md`, `docs/build-code-release.md` and `docs/log-export-azure-monitor.md`, and add the guide to `docs/README.md` and `README.md`. Leave the README's pre-release text for the launch.
- [ ] **Step 7: Run** `npm run test:scripts` and `npm run typecheck:scripts`. Expected: pass. Confirm that nothing from the old section was lost: each of its steps is in the guide or still in the admin README.
- [ ] **Step 8: Commit** `docs: add a step-by-step setup guide`, with `related #38`.

### Finish

- [ ] Update the design's two lines named in "Changes from the design" and commit.
- [ ] Run `node scripts/which-units.mts --base origin/main --head HEAD --title "docs: add a step-by-step setup guide"`. Expected: no bump.
- [ ] Ask Andrew whether "forks run release tags only" warrants an ADR. Write it only after a yes.
- [ ] Open the PR against `main` with `related #38`, not `closes`. State in the body that no fork has been deployed with this guide yet: the trial does that after the site PR.
