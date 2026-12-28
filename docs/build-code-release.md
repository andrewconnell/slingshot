# Build, code & release

**This is the master reference for how a change gets from a pull request to a release and a deploy.** It covers commit conventions, versioning, the release gate, deploy targets, skip markers, and recovery from the failure modes a release train can fall into.

Related docs: [`CLAUDE.md`](../CLAUDE.md) for architecture and commands, [`docs/adrs/`](adrs/) for the decisions behind all of it.

## The whole flow

Every push to `main` starts two independent things: release-please works out whether a version should be cut, and the Worker deploy workflows ask whether they are allowed to deploy. The **release gate** keeps those two in step, so nothing reaches production ahead of the version that describes it.

```mermaid
flowchart TD
    A["Open a PR<br/>Conventional Commit title"] --> B["version-advisor comments<br/>the predicted bump"]
    C["Squash-merge to main<br/>title becomes the commit"]
    B --> C
    C --> D{"Is the title a<br/>bumping type?"}
    D -->|"chore · docs · refactor<br/>style · test · ci · build"| E["No version change"]
    D -->|"feat · fix · perf<br/>revert · !"| F["release-please opens<br/>the release PR"]
    E --> G["Gate: nothing pending<br/>→ deploy immediately"]
    F --> H["Gate: bump pending<br/>→ deploy is HELD"]
    H --> I["You merge the release PR"]
    I --> J["Release commit:<br/>package.json version field changes"]
    J --> K["release-please cuts the<br/>tag + GitHub Release"]
    J --> L["Gate rule 1 fires<br/>→ deploy at the new version"]
    G --> M(["Live"])
    L --> M
```

The consequence worth internalising: **merging a release PR is a prerequisite for shipping, not bookkeeping.** While the product has a pending bump, nothing deploys.

## 1. Code

Conventional Commits.

- Title is at most 50 characters, with no Gitmoji and no emoji: `build: set up npm workspace root`
- Body as bullets: short statements, lowercase first character, lines at most 72 characters
- Footer trailers link work items: `closes #123` (task), `fixes #123` (bug), `related #123` (contributes to)

The **title decides the version**, because merges are squashed and release-please reads the squash commit. The repo allows squash merges only, takes the squash title from the PR title, deletes the branch on merge, and gives workflows a read-only default token. A refactor that changes observable behavior must be titled `fix:` or `feat:`. Titled `refactor:`, it ships silently unversioned.

## 2. Versioning

The whole product is one release unit (ADR [0002](adrs/0002-one-release-unit-for-the-product.md)): component `slingshot`, root `.`, tags `slingshot@x.y.z`. The packages `core`, `redirect`, `admin` and `cli` ship together and share one version. release-please runs in manifest mode, so there is one standing release PR.

| Commit type | Bump |
| --- | --- |
| `feat` | minor |
| `fix`, `perf`, `revert` | patch |
| `!` suffix or `BREAKING CHANGE:` footer | major |
| `chore`, `docs`, `refactor`, `style`, `test`, `ci`, `build` | **none** |

A commit set containing only non-bumping types produces **no release at all**, not a patch.

**What counts toward the release** is decided by path, then filtered by commit type. `exclude-paths` removes `docs/`, `site/`, `.claude/` and `.superpowers/` from the release. The commit type decides the bump, and `exclude-paths` only subtracts: a path being listed is not what causes a bump, and a `docs:` change under a listed path still bumps nothing.

Exclusion is **directory-prefix only**. release-please matches `<path>/`, never file equality, so a root-level file like `README.md` cannot be path-excluded. What keeps a docs-only edit to it from cutting a release is the commit type.

Preview a bump locally:

```bash
node scripts/which-units.mts --base origin/main --head HEAD --title "fix: handle empty slug"
node scripts/which-units.mts --check-paths   # every configured path still exists
```

Use `origin/main`, not a local `main`. A stale local ref moves the merge-base and pulls unrelated commits into the diff.

## 3. The release gate

Every Worker deploy workflow runs the [`check-pending-release`](../.github/actions/check-pending-release/action.yml) composite action after checkout (ADR [0003](adrs/0003-release-gated-deploys.md)).

```mermaid
flowchart TD
    S["Deploy workflow triggers"] --> F{"force: true<br/>via workflow_dispatch?"}
    F -->|yes| D(["DEPLOY"])
    F -->|no| S1{"1 · Did this push change the<br/>version field in package.json?"}
    S1 -->|"yes — this is the release commit"| D
    S1 -->|no| S2{"2 · Does the<br/>slingshot@version tag exist?"}
    S2 -->|no| X(["FAIL THE JOB<br/>versioned but never released"])
    S2 -->|yes| S3{"3 · Any bumping commits<br/>since that tag?"}
    S3 -->|yes| K(["SKIP<br/>merge the release PR to unblock"])
    S3 -->|no| D
```

**Rule 1 runs first, and that ordering is the design.** On the release commit, `release-please.yml` runs concurrently off the same push, so the new tag may not exist yet. A tag-based check is untrustworthy on precisely the one commit that must always deploy. Rule 1 is a pure two-tree diff of one JSON field and depends on nothing external. It keys on the version **field**, not the file, because a feature commit can touch `package.json` to add a dependency.

**Rule 3 asks "is a bump pending?", not "did this push bump?"** The weaker question leaks: a bumping commit followed by a non-bumping one would let the second ship the first at the old version.

**A missing tag fails the job on purpose.** Deploying would forfeit the invariant, and silently skipping would wedge production with no signal.

Gated checkouts use `fetch-depth: 0` with `filter: blob:none`, because the gate walks a tag-to-HEAD range, which a shallow checkout cannot see.

## 4. Deploy targets

The redirect and admin deploys and the CLI publish exist. The deploys run the gate above; the publish runs only for a published `slingshot@` release.

| Unit | Workflow | Target | Gated | Status |
| --- | --- | --- | --- | --- |
| `redirect` | `deploy-slingshot-redirect.yml` | Cloudflare Worker `slingshot-redirect`, the shortlink domains | yes | active |
| `admin` | `deploy-slingshot-admin.yml` | Cloudflare Worker `slingshot-admin`, REST API, MCP, OAuth (+ D1 migrations) | yes | active |
| `cli` | `publish-slingshot-cli.yml` | npm publish of `@andrewconnell/slingshot-cli` | yes (release event) | active |

The product site in `site/` is not part of the release unit. `site-pages.yml` publishes it to GitHub Pages from `main`, with no release gate, and only while `CI_SITE_DEPLOY_ENABLED` is `true`. See [The product site](site.md).

The CLI publish runs only for a published `slingshot@` release whose tag is on `main`, with `CI_NPM_PUBLISH_ENABLED=true`. It installs with `npm ci --ignore-scripts`, so no dependency's install script runs while the job can mint the OIDC token. It stamps the tag's version into `packages/cli/package.json` (the repo copy stays `0.0.0`) and publishes with npm trusted publishing and provenance: no npm token exists. It needs the one-time trusted-publisher setup on `npmjs.com`: package `@andrewconnell/slingshot-cli`, repository `andrewconnell/slingshot`, workflow `publish-slingshot-cli.yml`. A new configuration must complete its first publish within 2 days, so set it up just before the first release. Afterwards, set the package to "Require two-factor authentication and disallow tokens". First publish: how the first version reaches npm under trusted publishing is an open decision in ADR [0018](adrs/0018-cli-ships-as-an-esbuild-bundle-published-by-oidc-on-release.md) (Follow-Up Actions). Claude never runs `npm publish`. The deny rules in `.claude/settings.json` guard against an agent publishing by accident, but they are not a guarantee: npm trusted publishing, with the package set to disallow tokens, is the real control.

The redirect deploy never applies D1 migrations: `deploy-slingshot-admin.yml` owns them, so the redirect Worker answers 503 on D1 misses until the schema exists. The job skips unless the variable `CI_DEPLOY_ENABLED` is `true`, so forks and an instance that is not bootstrapped yet do not fail. Neither deploy attaches hostnames: the CLI adds them as Custom Domains, and the operator attaches the admin hostname. The admin deploy applies D1 migrations first, then deploys, so new admin code never meets an old schema. Every migration is expand/contract, because the redirect Worker deploys from the same release with no ordering (`.claude/rules/WORKERS.md`). Each deploy builds the Worker with `cf build`, then uploads that build with `cf deploy --prebuilt` (ADR [0032](adrs/0032-workers-are-built-and-deployed-with-the-cloudflare-cli.md)). `cloudflare.config.ts` reads the D1 and KV ids, the Worker vars and the optional OpenTelemetry logs destination (ADR [0012](adrs/0012-no-invocation-logs-on-either-worker.md)) from the environment, which the build step sets from the secrets of the same name. `scripts/check-instance-values.mts` runs first in that step: it fails when a required value is missing or malformed, and masks every value in the log. `--provision=false` makes the deploy fail on a missing database or namespace instead of creating one, and `--force` lets it replace a Worker that was last changed outside the workflow. That flag has nothing to do with the release gate's `force` input.

| Setting | Kind | What it is |
| --- | --- | --- |
| `CI_DEPLOY_ENABLED` | variable | Set to `true` to let the Worker deploy workflows run. Optional: unset skips the deploy job. |
| `CI_NPM_PUBLISH_ENABLED` | variable | Set to `true` to let the CLI publish workflow run. Optional: unset skips the publish job. Set it once the npm trusted publisher is configured. |
| `CI_SITE_DEPLOY_ENABLED` | variable | Set to `true` to let the product site's deploy, scan and monitor workflows run. Optional: unset skips every job in them ([`site.md`](site.md#publishing-switch)). |
| `CLOUDFLARE_ACCOUNT_ID` | secret | The Cloudflare account that hosts the Workers. `cf` reads it in both deploys, and it is also a var of the admin Worker, for the Analytics Engine SQL API. |
| `CLOUDFLARE_API_TOKEN` | secret | API token from the Edit Cloudflare Workers template, scoped to the instance account. The admin deploy also needs D1 Edit. If a deploy with a logs destination fails on the destination with an authorization error, add the Workers Observability permission. |
| `CLOUDFLARE_D1_DATABASE_ID` | secret | The id of the D1 database, read by the build. The admin deploy also applies the migrations to it. |
| `CLOUDFLARE_KV_LINKS_NAMESPACE_ID` | secret | The id of the `LINKS` KV namespace, read by the build. |
| `CLOUDFLARE_KV_OAUTH_NAMESPACE_ID` | secret | The id of the OAuth KV namespace (binding `OAUTH_KV`), read by the admin build. |
| `CLOUDFLARE_WORKER_ADMIN_HOSTNAME` | secret | The admin Worker's hostname, a var of both Workers. |
| `CLOUDFLARE_WORKER_REDIRECT_VERIFY_HOSTNAME` | secret | Optional. The cutover verify hostname, a var of the redirect Worker, empty when unset. Takes effect at the next redirect deploy. Unset it and redeploy after the last cutover. |
| `CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES` | secret | The identities allowed to sign in to the admin Worker. Reaches the Worker as a Worker secret, not a var. |
| `CLOUDFLARE_WORKER_ADMIN_ANALYTICS_TOKEN` | secret | A custom API token with only `Account` > `Account Analytics` > `Read`, scoped to the instance account. The admin Worker's nightly roll-up reads Analytics Engine with it. Delivered as a Worker secret (ADR [0025](adrs/0025-the-admin-worker-holds-an-analytics-read-token.md)). |
| `CLOUDFLARE_OBSERVABILITY_LOGS_DESTINATION` | secret | Optional. The name of a Logs destination created in the Cloudflare dashboard (**Observability** > **Destinations**), read by both builds. Unset leaves OpenTelemetry log export off. For Application Insights, see [`log-export-azure-monitor.md`](log-export-azure-monitor.md). |
| `OAUTH_GITHUB_CLIENT_ID` | secret | The GitHub OAuth app's client id, a var of the admin Worker. Optional: set for GitHub sign-in. |
| `OAUTH_GITHUB_CLIENT_SECRET` | secret | The GitHub OAuth app's client secret, delivered as a Worker secret. Optional: set for GitHub sign-in. |
| `OAUTH_MICROSOFT_CLIENT_ID` | secret | The Microsoft Entra app's client id, a var of the admin Worker. Optional: set for Microsoft sign-in. |
| `OAUTH_MICROSOFT_CLIENT_SECRET` | secret | The Microsoft Entra app's client secret, delivered as a Worker secret. Optional: set for Microsoft sign-in. |

The admin deploy needs at least one sign-in provider with both its client id and its client secret, and fails when a provider has only one of the two.

Instance values are secrets even though they only name resources, because GitHub shows variable values in plain text in the step headers of public logs, while secrets show as `***`. `CI_DEPLOY_ENABLED` and the other `_ENABLED` settings stay variables: they are feature switches, not instance values.

The Worker deploy workflows are path-gated to their package and `core`, the root `package.json`, `package-lock.json` and `tsconfig.base.json` (the release commit changes only the first two, so leaving them out would mean a release never deploys), and the workflow file itself, with a `!**/*.md` negation, so documentation edits alone do not redeploy. The tests and builds are **never** gated. Only the deploy step and the jobs downstream of it wait, so `main` stays validated even while a deploy is held. Tests gate pull requests, never deploys (ADR [0006](adrs/0006-tests-gate-prs-not-deploys.md)).

## 5. Skip markers

| Marker | Skips | Where it's valid |
| --- | --- | --- |
| `[skip ci]` | everything | Hand-written commits. **Never** on a release PR or commit: it would skip release-please's own release job, so no tag and no GitHub Release. |

`[skip ci]` is the only skip marker. There is no marker that skips deploys alone: deploy workflows are path-gated, and the release gate decides the rest.

**A release PR title carries no bracket group:** `chore: release${component} ${version}`. release-please re-parses its own generated title on merge to recover the version to tag, and the parser shipped in every published action (v4 to v5) escapes only the *first* `[` and `]`. A second group compiles as a regex character class and the anchored pattern can never match. `scripts/release-title-pattern.test.mts` round-trips the configured pattern through the shipped parser as a regression guard.

## 6. Runbook

**Ship a change.** Open a PR with a Conventional Commit title, read the version-advisor comment, squash-merge, and if it bumped, merge the release PR that appears. The release commit deploys.

**Deploy something the gate is holding.** Merge the release PR. That is the intended path.

**Force a deploy anyway.** `gh workflow run deploy-slingshot-redirect.yml -f force=true` for the redirect Worker, and `gh workflow run deploy-slingshot-admin.yml -f force=true` for the admin Worker. Dispatch respects the gate by default, and `force` is unavailable to automatic triggers.

**Check a CLI publish.** `gh release view slingshot@<x.y.z>` shows the release, and the `Publish slingshot-cli` workflow's run page shows the publish. To retry a failed publish, re-run the failed run: the release event cannot be re-dispatched by hand.

**Bootstrap an instance.** Follow [Set up Slingshot](setup.md).

**Check what the gate would decide.**

```bash
node scripts/which-units.mts --pending --unit .
# exit 0 + JSON  → answered; read .pending
# exit 2         → cannot answer (usually a missing tag)
```

**Check what merging the release PR would close.** release-please renders `related #N` trailers as `closes #N` in the release PR body. Before merging, run `gh pr view <n> --json closingIssuesReferences` so the merge does not close an issue that is not done.

**Rotate the release-please App key.** Generate a new key on the App's settings page, run `gh secret set CI_RELEASE_PLEASE_APP_PRIVATE_KEY < key.pem`, then delete the old key.

### Repository settings (one-time bootstrap)

```bash
REPO=$(gh repo view --json nameWithOwner -q .nameWithOwner)
```

1. Allow squash merges only, take the squash title from the PR, delete branches on merge, and turn off the wiki and projects.

   ```bash
   gh api -X PATCH repos/$REPO -F allow_squash_merge=true -F allow_merge_commit=false -F allow_rebase_merge=false -f squash_merge_commit_title=PR_TITLE -f squash_merge_commit_message=COMMIT_MESSAGES -F delete_branch_on_merge=true -F has_wiki=false -F has_projects=false
   ```

1. Enable Actions, require SHA pinning for third-party actions, and limit the default token to read access.

   ```bash
   gh api -X PUT repos/$REPO/actions/permissions -F enabled=true -f allowed_actions=all -F sha_pinning_required=true
   gh api -X PUT repos/$REPO/actions/permissions/workflow -f default_workflow_permissions=read -F can_approve_pull_request_reviews=false
   gh api -X PUT repos/$REPO/actions/permissions/fork-pr-contributor-approval -f approval_policy=first_time_contributors
   gh api -X PUT repos/$REPO/actions/permissions/artifact-and-log-retention -F days=60
   ```

1. Enable secret scanning and push protection, then turn on private vulnerability reporting.

   ```bash
   gh api -X PATCH repos/$REPO --input - <<< '{"security_and_analysis":{"secret_scanning":{"status":"enabled"},"secret_scanning_push_protection":{"status":"enabled"}}}'
   gh api -X PUT repos/$REPO/private-vulnerability-reporting
   ```

1. Create the `Lockdown main` ruleset on the default branch. The JSON body is pretty-printed here, and `--input -` reads it from the heredoc.

   ```bash
   gh api -X POST repos/$REPO/rulesets --input - <<'EOF'
   {
     "name": "Lockdown main",
     "target": "branch",
     "enforcement": "active",
     "conditions": {
       "ref_name": {
         "include": ["~DEFAULT_BRANCH"],
         "exclude": []
       }
     },
     "bypass_actors": [
       {
         "actor_id": 5,
         "actor_type": "RepositoryRole",
         "bypass_mode": "always"
       }
     ],
     "rules": [
       { "type": "non_fast_forward" },
       { "type": "required_signatures" },
       {
         "type": "pull_request",
         "parameters": {
           "required_approving_review_count": 0,
           "dismiss_stale_reviews_on_push": false,
           "require_code_owner_review": false,
           "require_last_push_approval": false,
           "required_review_thread_resolution": false,
           "allowed_merge_methods": ["squash"]
         }
       },
       {
         "type": "required_status_checks",
         "parameters": {
           "strict_required_status_checks_policy": false,
           "do_not_enforce_on_create": false,
           "required_status_checks": [
             { "context": "Run scripts/ unit tests" },
             { "context": "Audit workflows with zizmor" },
             { "context": "Verify workflow lockfile" },
             { "context": "package-tests" }
           ]
         }
       }
     ]
   }
   EOF
   ```

   > [!NOTE]
   > Required checks match the job's display `name:`, not its job id. If a job in `test-scripts.yml` or `test-packages.yml` is renamed, update the ruleset in the same PR, or the check stays pending and blocks every merge.

1. Install the release-please GitHub App on this repository by hand. Then set the variable `CI_RELEASE_PLEASE_APP_CLIENT_ID` and the secret `CI_RELEASE_PLEASE_APP_PRIVATE_KEY`. The release-please job runs only while the variable is set, so that forks, which have no App, skip it (ADR [0029](adrs/0029-forks-run-release-tags-only.md)). Deleting the variable turns releases off without an error.

1. Confirm the ruleset and the merge settings took effect.

   ```bash
   gh api repos/$REPO/rulesets
   gh repo view $REPO --json squashMergeAllowed,mergeCommitAllowed,rebaseMergeAllowed,deleteBranchOnMerge
   ```

## 7. Failure modes

**A release train stalls silently.** Symptom: the release PR merged, `.release-please-manifest.json` and the changelog updated, but there is no git tag and no GitHub Release, the PR is stuck on `autorelease: pending`, and the workflow still reports `success`. Cause: release-please could not re-parse the merged PR's title, either through a title pattern with two bracket groups or through **hand-editing a release PR title before merging**. Don't retitle release PRs. Recovery: push the missing tag by hand on the merged release commit (`git tag slingshot@X.Y.Z <release-commit> && git push origin slingshot@X.Y.Z`), then create the GitHub Release for it (`gh release create slingshot@X.Y.Z --generate-notes`).

**A deploy job fails with "tag does not exist".** The product is versioned on `main` but was never released: the stall above, or a manifest version whose release was never cut. This is the gate working. Cut the missing release; don't bypass it.

**A release deploy was cancelled or flaked, and now nothing deploys.** The gate skips every subsequent push, because rule 1 sees no version change and rule 3 finds the newer pending bump. Deploy jobs run with `cancel-in-progress: false` to make this rare, but a transient failure can still cause it. Recovery: a `force` dispatch.

**Nothing is deploying.** Check whether there is an open release PR. A pending bump holds every deploy. Merge it.

**release-please fails at the token step.** The job authenticates as a GitHub App, so a failure at `Create the release-please App token` means the App or its settings are wrong, and no release PR or tag gets made until it is fixed. The App needs **Contents** and **Pull requests** read and write, must be installed on this repo, and its client ID and private key live in `CI_RELEASE_PLEASE_APP_CLIENT_ID` and `CI_RELEASE_PLEASE_APP_PRIVATE_KEY`. The token step requests only those two scopes. Requesting a scope the App lacks fails token creation outright.

## Reference

| Thing | Where |
| --- | --- |
| Release config | [`release-please-config.json`](../release-please-config.json), [`.release-please-manifest.json`](../.release-please-manifest.json) |
| Gate action | [`.github/actions/check-pending-release/`](../.github/actions/check-pending-release/) |
| Bump resolver | [`scripts/which-units.mts`](../scripts/which-units.mts) |
| Title-pattern guard | [`scripts/release-title-pattern.test.mts`](../scripts/release-title-pattern.test.mts) |
| Release orchestration | [`.github/workflows/release-please.yml`](../.github/workflows/release-please.yml) |
| CLI publish | [`.github/workflows/publish-slingshot-cli.yml`](../.github/workflows/publish-slingshot-cli.yml) (a published `slingshot@` release) |
| PR version advisor | [`.github/workflows/version-advisor.yml`](../.github/workflows/version-advisor.yml) |
| scripts/ tests | [`.github/workflows/test-scripts.yml`](../.github/workflows/test-scripts.yml) (PRs and pushes to `main`) |
| package tests | [`.github/workflows/test-packages.yml`](../.github/workflows/test-packages.yml) (PRs and pushes to `main`; never gates a deploy) |
| product site | [`site.md`](site.md): its tests, Pages deploy, scans and monitor |
| Run the script tests | `npm run test:scripts` |
| Run the package tests | `npm test` |
| Lint the workflows | `npm run lint:workflows` (needs `brew install actionlint`) |

**Decisions:** ADR [0002](adrs/0002-one-release-unit-for-the-product.md) (one release unit) · [0003](adrs/0003-release-gated-deploys.md) (release-gated deploys) · [0006](adrs/0006-tests-gate-prs-not-deploys.md) (tests gate PRs) · [0007](adrs/0007-least-privilege-workflows-and-zizmor.md) (least privilege) · [0008](adrs/0008-workflow-dependencies-are-locked-in-actions-lock.md) (`actions.lock`)
