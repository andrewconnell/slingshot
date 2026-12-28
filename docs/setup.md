# Set up Slingshot

Run your own Slingshot: a fork of this repo that deploys two Workers to your Cloudflare account, an MCP server your agent manages links through, and a first shortlink that redirects on your own domain.

The examples use `links.example.com` for the admin hostname and `go.example.com` for the shortlink domain. Replace both with your own hostnames. Replace every `<...>` with your own value. `<owner>` is the GitHub account or organization that holds the fork.

- **Cost:** Slingshot assumes the Workers Paid plan. The hourly link health check needs more subrequests per run than the Free plan allows. See [Cloudflare's Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/).
- **Domains:** the zones of both hostnames must be active in the same Cloudflare account that runs the Workers.
- **Redirect rules:** a Cloudflare redirect rule runs before a Worker. A rule that matches either hostname, such as one for all requests to the zone, breaks sign-in or every shortlink. Look under **Rules** > **Overview** in each zone, and under **Bulk Redirects** in the account. Limit such a rule to the hostnames it is meant for.
- **One instance per account:** the Worker names are fixed, so a second install in the same account replaces the first.

## Before you start

You need:

- A Cloudflare account with your domain on it
- A GitHub account
- Git and the [GitHub CLI](https://cli.github.com/), signed in with `gh auth login`
- Node.js `>=22.19.0 <23` or `>=24.2.0`, with npm
- A `bash` or `zsh` terminal

Check the tools and the GitHub sign-in:

<!-- include:start prerequisites -->
```shell
node --version
npm --version
gh auth status
```

Node.js must be `>=22.19.0 <23` or `>=24.2.0`. `gh auth status` must show the account that will own or manage the fork, and its token scopes must include `workflow`. Pushing a release changes workflow files, which GitHub refuses without that scope. To add it, run `gh auth refresh -s workflow`.
<!-- include:end prerequisites -->

Never paste a token or a client secret into a chat, a file in the repo or a command line. This guide enters each one at a prompt.

## Fork the repo

<!-- include:start fork -->
Fork the repo, clone the fork and install its dependencies, which include `cf`, the Cloudflare CLI. To fork into an organization, add `--org <owner>` to the first command.

```shell
gh repo fork andrewconnell/slingshot --clone &&
  cd slingshot &&
  gh repo set-default <owner>/slingshot &&
  gh repo set-default --view &&
  npm ci
```

`gh repo set-default --view` must print `<owner>/slingshot`, the fork. `gh workflow` and `gh run` use that default. `gh secret` and `gh variable` do not: in a clone with an `upstream` remote, `gh variable` targets `upstream` and `gh secret` refuses to choose. Always give those two `--repo <owner>/slingshot`.
<!-- include:end fork -->

Run every later command from the `slingshot` directory.

### Start at the latest release

A fork deploys a release, never unreleased work. The deploy workflows check this and need the release tags to do it.

<!-- include:start start-at-release -->
Point the fork's `main` at the latest Slingshot release and push the release tags. Run this on `main`, right after you fork.

> [!CAUTION]
> `git reset --hard` discards uncommitted changes and local commits you have not pushed. The `git merge-base` check does not look for either. It checks only that the fork's `main` on GitHub has no commits of its own.

```shell
git fetch upstream --tags &&
  git merge-base --is-ancestor origin/main upstream/main &&
  git reset --hard "$(gh release view --repo andrewconnell/slingshot --json tagName --jq .tagName)" &&
  git push --force-with-lease origin main
git push origin 'refs/tags/slingshot@*:refs/tags/slingshot@*'
```

The reset prints `HEAD is now at`, followed by the release commit. If that line is missing, stop: nothing was reset, and `main` was not pushed. An error from `git fetch` means that the clone cannot reach `upstream`. If there is no error at all, the fork's `main` has commits of its own, which the reset would drop: the `git merge-base` check stops the reset without a message. The last command pushes only tags, so it is harmless in both cases.
<!-- include:end start-at-release -->

### Turn on Actions

GitHub does not run workflows on a fork until someone enables them.

<!-- include:start enable-actions -->
Turn on Actions for the fork, then list the state of each workflow:

```shell
gh api -X PUT repos/<owner>/slingshot/actions/permissions -F enabled=true -f allowed_actions=all
gh api repos/<owner>/slingshot/actions/workflows --jq '.workflows[] | "\(.state) \(.path)"'
```

`deploy-slingshot-admin.yml` and `deploy-slingshot-redirect.yml` must both show `active`. GitHub does not document whether the API is enough for a fork. If a workflow is missing or not `active`, or a later workflow run does not start, open the fork's **Actions** tab on GitHub and click the button that enables workflows.
<!-- include:end enable-actions -->

## Create the Cloudflare resources

This section uses `cf`, the [Cloudflare CLI](https://developers.cloudflare.com/cf/). `npx` downloads it, so there is nothing to install. It keeps its own sign-in and does not use or change a Wrangler one. The deploy workflows use the version that the repo installs.

Sign in to Cloudflare with `npx -y cf@1 auth login`.

<!-- include:start cloudflare-resources -->
Slingshot needs one D1 database and two KV namespaces. First check the account:

```shell
npx -y cf@1 auth whoami --json
```

`authenticated` must be `true`, and `accounts` lists the accounts you can use with their ids. If it lists several, run `export CLOUDFLARE_ACCOUNT_ID=<account id>` in the same terminal before every other `cf` command, so that each one uses the account you chose. Then check what exists in it:

```shell
npx -y cf@1 d1 list
npx -y cf@1 kv namespaces list --per-page 100
```

Create each resource only when the lists do not show it:

```shell
npx -y cf@1 d1 create --name slingshot
npx -y cf@1 kv namespaces create --title slingshot-links
npx -y cf@1 kv namespaces create --title slingshot-oauth
```

Keep the account id, the database id (`uuid`) and the two namespace ids (`id`) for the GitHub secrets. Do not put them in a `cloudflare.config.ts` file: the deploy supplies them, and a changed file blocks later updates.

Both Workers also use Workers Analytics Engine, which some accounts must enable first. Open the [Analytics Engine page](https://dash.cloudflare.com/?to=/:account/workers/analytics-engine) in the Cloudflare dashboard, and enable it if the page asks you to. If it does not ask, there is nothing to do. Do not create a dataset: Cloudflare creates it when the first click is recorded.
<!-- include:end cloudflare-resources -->

| Resource | Binding | Holds |
| --- | --- | --- |
| D1 database `slingshot` | `DB` | Everything: links, domains, templates, click totals |
| KV namespace `slingshot-links` | `LINKS` | A cache of links and domains for the redirect Worker |
| KV namespace `slingshot-oauth` | `OAUTH_KV` | OAuth clients, grants and tokens |

## Create the sign-in app

You sign in to Slingshot with GitHub or Microsoft. One provider is enough. Use GitHub unless you need Microsoft accounts.

### GitHub

GitHub has no API for this step. Create the app on the GitHub website:

1. Click your profile picture, then **Settings** > **Developer settings** > **OAuth apps**.
1. Click **New OAuth App**. If you have no apps yet, the button is **Register a new application**.
1. Enter these values:

    <!-- include:start github-app -->
    | Field | Value |
    | --- | --- |
    | Application name | `Slingshot` |
    | Homepage URL | `https://links.example.com` |
    | Authorization callback URL | `https://links.example.com/oauth/callback/github` |

    Replace `links.example.com` with your admin hostname. The callback URL must match it exactly.
    <!-- include:end github-app -->

1. Click **Register application**.
1. Copy the **Client ID**.
1. Click **Generate a new client secret** and keep the page open. You enter both values in [Set the secrets](#set-the-secrets).

### Microsoft

Skip this section if you use GitHub.

<!-- include:start microsoft-app -->
Create a Microsoft Entra app registration with these values:

| Field | Value |
| --- | --- |
| Name | `Slingshot` |
| Supported account types | **Any Entra ID Tenant + Personal Microsoft accounts** |
| Redirect URI platform | **Web** |
| Redirect URI | `https://links.example.com/oauth/callback/microsoft` |

Replace `links.example.com` with your admin hostname. With the Azure CLI signed in (`az login --allow-no-subscriptions`), first look for an existing app:

```shell
az ad app list --display-name Slingshot --query '[].{name:displayName, appId:appId}' --output table
```

Create it only when the list does not show it. The first command prints the application (client) id, which the second one needs:

```shell
az ad app create --display-name Slingshot \
  --sign-in-audience AzureADandPersonalMicrosoftAccount \
  --requested-access-token-version 2 \
  --web-redirect-uris https://links.example.com/oauth/callback/microsoft \
  --query appId --output tsv
az ad sp create --id <application client id>
```

Personal Microsoft accounts require access token version `2`. Without the Azure CLI, create the app in the [Microsoft Entra admin center](https://entra.microsoft.com) under **Entra ID** > **App registrations** > **New registration**. If the form does not ask for the redirect URI, add it to the app under **Authentication** > **Add Redirect URI**.

Create the client secret yourself, in a browser: open the app, then **Certificates & secrets** > **Client secrets** > **New client secret**. Copy its **Value**, not its id. Microsoft shows the value once. The secret expires after at most 24 months, and Microsoft sign-in stops until you replace it.
<!-- include:end microsoft-app -->

## Create the tokens

In the Cloudflare dashboard, select your profile icon > **Settings** > **User settings** > **API credentials** > **API tokens** > **Create token**. Create the deploy token from the **Edit Cloudflare Workers** template, and the other two with **Start from scratch**.

<!-- include:start tokens -->
Create three separate Cloudflare API tokens. Limit each one to the Cloudflare account that runs Slingshot, and to the zones of your two hostnames where it has zone permissions.

| Token | Permissions | Where it is used |
| --- | --- | --- |
| Deploy | The **Edit Cloudflare Workers** template, plus Account > D1 > Edit | GitHub secret `CLOUDFLARE_API_TOKEN`. Only the deploy workflows use it |
| Analytics | Account > Account Analytics > Read, and nothing else | GitHub secret `CLOUDFLARE_WORKER_ADMIN_ANALYTICS_TOKEN`. The admin Worker reads click data with it |
| Operator | Account > Workers Scripts > Edit, Zone > Zone > Read, Zone > DNS > Edit, Zone > Workers Routes > Edit | Your own terminal, for `slingshot domain attach`. Never a GitHub secret |

Cloudflare's API and some of its pages call the Edit level Write. Cloudflare shows each token once. Store it in a password manager until you enter it.
<!-- include:end tokens -->

Give the analytics token no other permission: it is stored in an internet-facing Worker. To replace a token later, see [Replace a token or secret](#replace-a-token-or-secret).

## Set the secrets

Every instance value is a GitHub secret, not a variable. The fork's logs are public, and GitHub prints variables in them in plain text but masks secrets as `***` ([rule R6](ci-naming-conventions.md)).

<!-- include:start secrets -->
| Secret | Value | Required |
| --- | --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | The Cloudflare account id | Yes |
| `CLOUDFLARE_API_TOKEN` | The deploy token | Yes |
| `CLOUDFLARE_D1_DATABASE_ID` | The id of the `slingshot` database | Yes |
| `CLOUDFLARE_KV_LINKS_NAMESPACE_ID` | The id of the `slingshot-links` namespace | Yes |
| `CLOUDFLARE_KV_OAUTH_NAMESPACE_ID` | The id of the `slingshot-oauth` namespace | Yes |
| `CLOUDFLARE_WORKER_ADMIN_HOSTNAME` | The admin hostname, lowercase, without `https://` | Yes |
| `CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES` | The allow-list: who may sign in | Yes |
| `CLOUDFLARE_WORKER_ADMIN_ANALYTICS_TOKEN` | The analytics token | Yes |
| `OAUTH_GITHUB_CLIENT_ID` | The GitHub OAuth app's client id | Optional: GitHub sign-in |
| `OAUTH_GITHUB_CLIENT_SECRET` | The GitHub OAuth app's client secret | Optional: GitHub sign-in |
| `OAUTH_MICROSOFT_CLIENT_ID` | The Entra app's application (client) id | Optional: Microsoft sign-in |
| `OAUTH_MICROSOFT_CLIENT_SECRET` | The Entra app's client secret value | Optional: Microsoft sign-in |
| `CLOUDFLARE_OBSERVABILITY_LOGS_DESTINATION` | The name of an OpenTelemetry logs destination. Unset, no logs are exported | Optional |

At least one sign-in provider is required. Set both `OAUTH_*` secrets of the provider you use, and leave the other provider's two unset. The admin deploy fails when no provider is complete, or when a provider has only one of its two secrets.
<!-- include:end secrets -->

### Set the ids, the hostname and the allow-list

<!-- include:start set-ids -->
These values are not credentials, so they can be piped in. `--repo` is required on every `gh secret` command, because the clone has two remotes.

```shell
printf %s '<account id>' | gh secret set CLOUDFLARE_ACCOUNT_ID --repo <owner>/slingshot
printf %s '<database id>' | gh secret set CLOUDFLARE_D1_DATABASE_ID --repo <owner>/slingshot
printf %s '<links namespace id>' | gh secret set CLOUDFLARE_KV_LINKS_NAMESPACE_ID --repo <owner>/slingshot
printf %s '<oauth namespace id>' | gh secret set CLOUDFLARE_KV_OAUTH_NAMESPACE_ID --repo <owner>/slingshot
printf %s 'links.example.com' | gh secret set CLOUDFLARE_WORKER_ADMIN_HOSTNAME --repo <owner>/slingshot
```

The allow-list names who may sign in. For GitHub sign-in, it holds the numeric id of the account `gh` is signed in to. Read the id first:

```shell
gh api user --jq .id
```

It must print a number. If it does not, stop. Put the number in place of `<numeric user id>`, and sign in to Slingshot with that same account:

```shell
printf %s 'github:<numeric user id>' | gh secret set CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES --repo <owner>/slingshot
```

For Microsoft sign-in, you do not know your identity key yet. Set this placeholder instead, which admits nobody, and replace it after your first sign-in attempt:

```shell
printf %s 'microsoft:00000000-0000-0000-0000-000000000000/00000000-0000-0000-0000-000000000000' | gh secret set CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES --repo <owner>/slingshot
```
<!-- include:end set-ids -->

To admit several people, separate the entries with commas. See the [allow-list format](../packages/admin/README.md#allow-list).

Copy the Microsoft placeholder exactly:

- An empty value fails the deploy's settings check.
- A malformed entry makes sign-in answer `500` without showing your key.
- A real-looking entry such as `github:1` is a real GitHub account, which could sign in.
- Entra never issues an all-zero tenant or object id, so the placeholder denies everyone.

### Set the tokens and the client secrets

<!-- include:start set-secrets -->
A person runs these commands in their own terminal. Each one prompts for the value, so it reaches neither the shell history nor a chat. Paste the value and press Enter. Never pass a value with a flag or on the command line.

Run one command at a time: copy it, wait for its prompt, enter the value, and wait for the confirmation before you copy the next one. If you copy two commands together, the first prompt can take the second command as its value.

```shell
gh secret set CLOUDFLARE_API_TOKEN --repo <owner>/slingshot
```

```shell
gh secret set CLOUDFLARE_WORKER_ADMIN_ANALYTICS_TOKEN --repo <owner>/slingshot
```

For GitHub sign-in:

```shell
gh secret set OAUTH_GITHUB_CLIENT_ID --repo <owner>/slingshot
```

```shell
gh secret set OAUTH_GITHUB_CLIENT_SECRET --repo <owner>/slingshot
```

For Microsoft sign-in:

```shell
gh secret set OAUTH_MICROSOFT_CLIENT_ID --repo <owner>/slingshot
```

```shell
gh secret set OAUTH_MICROSOFT_CLIENT_SECRET --repo <owner>/slingshot
```

Check the names. GitHub never shows the values:

```shell
gh secret list --repo <owner>/slingshot
```

With one sign-in provider, the list shows 10 secrets: eight that start with `CLOUDFLARE_` and two that start with `OAUTH_`. An optional logs destination adds one more.
<!-- include:end set-secrets -->

## Deploy

The admin Worker goes first, because its workflow creates the database tables. Until they exist, the redirect Worker answers `503`.

<!-- include:start deploy -->
Turn deploys on, then deploy the admin Worker:

```shell
gh variable set CI_DEPLOY_ENABLED --body true --repo <owner>/slingshot
gh workflow run deploy-slingshot-admin.yml
gh run list --workflow deploy-slingshot-admin.yml --limit 1
```

A run can take a few seconds to appear. Repeat the last command until the run you started is `completed` and shows `success`. Only then deploy the redirect Worker, and wait for it the same way:

```shell
gh workflow run deploy-slingshot-redirect.yml
gh run list --workflow deploy-slingshot-redirect.yml --limit 1
```

A run can show `success` without deploying, when the release check holds it back. Take each run's id from the list and check its steps:

```shell
gh run view <run id> --json jobs --jq '.jobs[].steps[] | "\(.conclusion) \(.name)"'
```

The `Deploy the Worker` step must show `success`, not `skipped`. A run that shows `skipped` as a whole means that `CI_DEPLOY_ENABLED` is not `true` on the fork. When a step failed, `gh run view <run id> --log-failed` shows why, and names any secret that is missing. Error `10089`, `You need to enable Analytics Engine`, means that Workers Analytics Engine is not enabled on the Cloudflare account. Enable it on the [Analytics Engine page](https://dash.cloudflare.com/?to=/:account/workers/analytics-engine), then run the workflow again. If the page has nothing to enable, see the [Cloudflare issue about this error](https://github.com/cloudflare/workers-sdk/issues/9312).
<!-- include:end deploy -->

If the release check holds a deploy, the run's summary page on GitHub gives the reason. The usual cause is a `main` that is not at a release, see [Start at the latest release](#start-at-the-latest-release).

## Attach the admin hostname and rate-limit it

Do both in the Cloudflare dashboard. The deploy never attaches hostnames.

### Attach the hostname

<!-- include:start attach-admin-hostname -->
1. Go to **Workers & Pages** and select `slingshot-admin`.
1. Go to **Settings** > **Domains & Routes** > **Add** > **Custom Domain**.
1. Enter your admin hostname, such as `links.example.com`, and select **Add Custom Domain**. Cloudflare refuses a hostname that has a CNAME record. Check what uses that record before you delete it.
1. Wait for the certificate, then check that the Worker answers:

    ```shell
    curl -s https://links.example.com/.well-known/oauth-authorization-server
    ```

    The answer is a JSON document whose `issuer` is `https://links.example.com`.
<!-- include:end attach-admin-hostname -->

### Rate-limit the public endpoints

These endpoints need no sign-in, so anyone who finds the hostname can script them, and every call writes to KV:

| Path | Methods | Why |
| --- | --- | --- |
| `/oauth/register` | `POST` | Each call stores a client record in `OAUTH_KV` for 90 days |
| `/authorize` | `GET`, `POST` | Each consent page and each answer writes to `OAUTH_KV` |
| `/oauth/token` | `POST` | Each code exchange and refresh writes to `OAUTH_KV` |
| `/oauth/callback/github`, `/oauth/callback/microsoft` | `GET` | Each callback consumes its state and stores the grant in `OAUTH_KV` |

On Workers Paid, KV writes over the included amount are billed. On the Workers Free plan, the account has 1,000 KV writes a day, shared with `LINKS`: a flood of these calls locks out sign-in, token refresh and link changes until the daily limit resets.

In the zone of the admin hostname, go to **Security** > **Security rules** and select **Create rule** > **Rate limiting rules**. Every Cloudflare plan has rate limiting rules, and the Free plan includes one.

<!-- include:start rate-limit -->
Create one rate limiting rule in the zone of the admin hostname. The expression depends on the zone's plan.

On Pro and above, replace `links.example.com` with your admin hostname:

```text
http.host eq "links.example.com" and http.request.uri.path in {"/oauth/register" "/authorize" "/oauth/token" "/oauth/callback/github" "/oauth/callback/microsoft"}
```

On Free, a rate limiting rule cannot match the hostname, so match the paths alone:

```text
http.request.uri.path in {"/oauth/register" "/authorize" "/oauth/token" "/oauth/callback/github" "/oauth/callback/microsoft"}
```

The Free rule applies to those paths on every hostname in the zone, not only the admin hostname.

Count by IP and choose the **Block** action. Use the row for the zone's plan:

| Zone plan | Requests | Period | Block for |
| --- | --- | --- | --- |
| Free | 10 | 10 seconds | 10 seconds (the only period and duration the Free plan offers) |
| Pro and above | 20 | 1 minute | 10 minutes |

With one sign-in provider, keep both callback paths: the unused one is harmless.
<!-- include:end rate-limit -->

One person signing in sends about 5 of these requests (register, consent page, consent answer, callback, token exchange), spread over the time the person takes to click and sign in, so the limits do not get in the way. Raise them if several clients sign in at once from the same IP.

The rule limits the rate per IP. It does not cap the daily total, so it slows abuse rather than prevents it. A Workers rate-limiting binding in the Worker itself is a possible follow-up.

## Connect your MCP client

<!-- include:start connect -->
Add the MCP server to your client. For Claude Code:

```shell
claude mcp add --transport http slingshot https://links.example.com/mcp
```

Then start Claude Code in the same directory, run `/mcp`, select `slingshot` and sign in through the browser. In any other MCP client that supports OAuth, add `https://links.example.com/mcp` as a streamable HTTP server. Replace `links.example.com` with your admin hostname.

Call the `whoami` tool to check the connection. It returns your account.
<!-- include:end connect -->

Claude Code adds the server for the current directory only. To use it everywhere, add `--scope user` to the command.

### The Claude apps

Claude on the web, Claude Desktop and the Claude mobile apps connect to Slingshot as a custom connector. Add it once, and it is available in every Claude app signed in to the same account, the mobile apps included.

1. Open **Settings** > **Connectors** and select **Add custom connector**.
1. Enter a name, such as `Slingshot`, and `https://links.example.com/mcp` as the URL. Leave the client ID and client secret under **Advanced settings** empty: Slingshot supports dynamic client registration, so Claude registers itself.
1. Select **Add**, then **Connect**, and sign in on the page that opens.
1. In a chat, turn the connector on in the tools menu, and ask Claude to call the `whoami` tool.

On a Team or Enterprise plan, an owner adds the custom connector for the organization, and each member then connects it and signs in. Each member's identity must be on the allow-list.

### VS Code

Run **MCP: Add Server** from the Command Palette, choose **HTTP**, enter `https://links.example.com/mcp` and name the server `slingshot`. Or add it to `.vscode/mcp.json`:

```json
{
  "servers": {
    "slingshot": {
      "type": "http",
      "url": "https://links.example.com/mcp"
    }
  }
}
```

Start the server from the list of MCP servers, and sign in when VS Code asks.

### Other clients

Any client that supports a streamable HTTP server with OAuth can connect. Add `https://links.example.com/mcp` as the server address. The client finds the authorization server at `https://links.example.com/.well-known/oauth-protected-resource`, registers itself, and opens the sign-in page. A client that needs a client ID entered by hand does not work, because Slingshot issues client IDs only through registration.

### What you see when you sign in

1. A consent page names the client that asks for access and where the access is sent: Claude's own website for the Claude apps, or an app on your computer for Claude Code, with a warning to continue only if you started the sign-in. A client that registered itself shows that its name is not verified.
1. One **Continue with** button for each sign-in provider of your instance, GitHub or Microsoft, and a **Deny** button.
1. The provider's own sign-in page.

Only an identity on `CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES` gets in. Any other identity gets the "Sign-in refused" page described below, and the client gets no access.

### Which clients show the views

Some tools open a view, an interactive page inside the chat: `get_stats` opens the click statistics, `open_link_editor` the link editor, `bulk_dry_run`, `bulk_confirm` and `csv_dry_run` the bulk change, and `not_found_report` the not-found report. Clients that support MCP Apps show the views, such as Claude on the web, Claude Desktop and VS Code. Claude Code and other clients show each tool's text result instead, and every task still works through the other tools.

### If the sign-in provider shows a redirect URI error

GitHub says the `redirect_uri` is not associated with the application, and Microsoft shows error `AADSTS50011`. The sign-in app does not have Slingshot's callback URL. Set it to exactly `https://links.example.com/oauth/callback/github` or `https://links.example.com/oauth/callback/microsoft`, as described in [Create the sign-in app](#create-the-sign-in-app), then sign in again.

### If the page says "Sign-in refused"

The account you signed in with is not on the allow-list. This always happens on the first Microsoft sign-in, because of the placeholder. The page shows the account's identity key.

1. Put that key in the allow-list. This replaces the whole list, so include every entry you want to keep:

    ```shell
    printf %s '<identity key>' | gh secret set CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES --repo <owner>/slingshot
    ```

1. Deploy the admin Worker again, and wait for the run to succeed:

    ```shell
    gh workflow run deploy-slingshot-admin.yml
    ```

1. Sign in again.

### If the connector stays disconnected

1. Check that the admin Worker answers. This must print `401`:

    ```shell
    curl -s -o /dev/null -w '%{http_code}\n' https://links.example.com/mcp
    ```

    Anything else means the hostname is not attached, the deploy did not succeed, or a redirect rule or another Cloudflare rule in the zone answers first.

1. If the sign-in page showed an error, fix that first: see the sections above.
1. If the client or the browser shows `429`, the rate limiting rule stopped the sign-in. Wait for the block to end, and raise the limits if several people sign in from the same network.
1. Remove the server or connector from the client, add it again and sign in again. The client can hold on to an old registration or old tokens, and adding it again starts over with new ones.

## Add a shortlink domain

First add the domain to Slingshot. Ask your agent to add `go.example.com` as a shortlink domain, which calls the `create_domain` tool. Then attach the hostname to the redirect Worker with the CLI.

<!-- include:start attach-domain -->
The domain must exist in Slingshot first: create it with the `create_domain` MCP tool. A person then runs these commands in their own terminal, on a computer with a browser.

Install the CLI and sign in:

```shell
npm install -g @andrewconnell/slingshot-cli
slingshot login --api-url https://links.example.com
```

The sign-in must end with `Signed in to https://links.example.com`. If `SLINGSHOT_API_TOKEN` is set in the terminal, the CLI uses it instead of the sign-in, so run `unset SLINGSHOT_API_TOKEN` first.

Enter your own Cloudflare token at the `read` prompt, which shows nothing as you type and keeps the token out of the shell history. Use the operator token, never the deploy token. It needs Account > Workers Scripts > Edit, Zone > Zone > Read, Zone > DNS > Edit and Zone > Workers Routes > Edit.

Run this command alone. Enter the value, press Enter, and wait for the shell prompt before you copy the next command:

```shell
read -rs CLOUDFLARE_API_TOKEN && export CLOUDFLARE_API_TOKEN
```

Preview the change:

```shell
export CLOUDFLARE_ACCOUNT_ID=<account id> SLINGSHOT_API_URL=https://links.example.com
slingshot domain attach go.example.com --dry-run
```

It must print `Would attach go.example.com to slingshot-redirect`, or `go.example.com is already attached to slingshot-redirect` when an earlier run attached it. Both are fine. If it prints neither, stop, and run `unset CLOUDFLARE_API_TOKEN`. If it lists DNS records that block the attach, the hostname is already in use. If the preview is right, attach the domain, then remove the token from the terminal:

```shell
slingshot domain attach go.example.com
unset CLOUDFLARE_API_TOKEN
```

It must print `Attached go.example.com to slingshot-redirect` or `go.example.com is already attached to slingshot-redirect`. It then creates three DNS records that let agents discover Slingshot from the domain. It prints `Created` for each one that was missing, or `Agent discovery records for go.example.com are already published`. If it says that the discovery records were not published, the domain is attached but its certificate is not ready. Wait a few minutes, enter the token again, run the same `slingshot domain attach` command, then run `unset CLOUDFLARE_API_TOKEN` again.
<!-- include:end attach-domain -->

A warning that DNSSEC is not active does not stop the attach. Agents treat the discovery records as unvalidated until you turn DNSSEC on for the zone, see [Agent discovery records](../packages/cli/README.md#agent-discovery-records). The admin hostname can carry the same kind of records, which you add yourself, see [Agent discovery](../packages/admin/README.md#agent-discovery).

To move a domain that already serves shortlinks from another service, do not follow this section. Use the [cutover runbook](../packages/cli/README.md#cutover-runbook).

## Create your first link

Ask your agent to create a link on `go.example.com` with the slug `launch` and the destination `https://www.example.com/`, which calls the `create_link` tool.

<!-- include:start check-link -->
Check that the link redirects. This example expects a link on `go.example.com` with the slug `launch`. Slugs are case-sensitive.

```shell
curl -sI https://go.example.com/launch
```

The answer must have status `302` and a `location` header with the link's destination.
<!-- include:end check-link -->

Then open the link in a browser. The visit does not show in the statistics right away: a nightly job counts the clicks of each complete UTC day, so a click appears after the next 02:30 UTC run that follows the end of its day. Only visits from people count, so the `curl` check never shows.

## Update

<!-- include:start update -->
Move the fork to the newest Slingshot release:

```shell
git fetch upstream --tags &&
  git switch main &&
  git merge --ff-only "$(gh release view --repo andrewconnell/slingshot --json tagName --jq .tagName)" &&
  git push origin 'refs/tags/slingshot@*:refs/tags/slingshot@*' &&
  git push origin main
```

The tags go first, because the deploys need the release's tag. When the push moves the fork's `main` to a newer release, it starts both deploys, with no command from you. A run can take a few seconds to appear. Check that the run your push started shows `success` for both:

```shell
gh run list --workflow deploy-slingshot-admin.yml --limit 1
gh run list --workflow deploy-slingshot-redirect.yml --limit 1
```

Compare each run's time with the time of your push: when no run has appeared, the list shows an older one. If none appears after a minute, start both workflows yourself, then check again:

```shell
gh workflow run deploy-slingshot-admin.yml
gh workflow run deploy-slingshot-redirect.yml
```

If the merge fails, stop: nothing was pushed. Your `main` has commits of its own, or the working copy has local changes. If the merge prints `Already up to date`, your local `main` already holds the newest release. The push still publishes any local commits on `main`, and that push can start a deploy.
<!-- include:end update -->

Your own commits on `main` make the fast-forward to the next release fail. From then on you merge each release yourself. A push of your own commits can also start a deploy.

Give your own commits a type that does not bump the version, such as `chore:`. The release check reads the commit messages since the last release. A commit bumps the version when its title has a type such as `feat:` or `fix:`, or its body has a `BREAKING CHANGE:` line. While one does, the check holds every deploy, except for a push that brings a different release. In this repo, merging the release PR clears the hold. A fork has no release PR, so one such commit on `main` also holds the deploys you start by hand, including the one after you replace a secret. See the [release gate](build-code-release.md) and ADR [0029](adrs/0029-forks-run-release-tags-only.md).

### Replace a token or secret

1. Create the replacement in the Cloudflare dashboard, or in the sign-in app.
1. Enter it at the prompt of `gh secret set <NAME> --repo <owner>/slingshot`.
1. Deploy again. The deploy token needs no deploy. Every other secret reaches the Workers only through one.
1. Delete the old token or client secret.

To switch sign-in providers, see [Turning a provider off](../packages/admin/README.md#turning-a-provider-off).

## Export logs

Optional. Slingshot can send both Workers' logs to your own OpenTelemetry collector.

1. In the Cloudflare dashboard, go to **Observability** > **Destinations** and select **Add destination**.
1. Choose the type **Logs**. Enter your collector's OTLP logs endpoint and its authentication header.
1. Set the destination's name as a secret:

    ```shell
    gh secret set CLOUDFLARE_OBSERVABILITY_LOGS_DESTINATION --repo <owner>/slingshot
    ```

1. Deploy both Workers again:

    ```shell
    gh workflow run deploy-slingshot-admin.yml
    gh workflow run deploy-slingshot-redirect.yml
    ```

If a deploy fails on the destination with an authorization error, add the Workers Observability permission to the deploy token.

Only application logs are exported: the Workers' `console.*` lines, never invocation logs or traces (ADR [0012](adrs/0012-no-invocation-logs-on-either-worker.md)). A failed scheduled job shows as its `slingshot: job failed` line, see [Job logs](../packages/admin/README.md#job-logs). Whether uncaught exceptions are exported is not confirmed. Persisted logs count toward Workers Observability usage.

Azure Monitor cannot be the destination directly, because its OTLP ingestion accepts only expiring Microsoft Entra tokens and a destination's headers are fixed. Relay through a collector as described in [Export logs to Azure Monitor / Application Insights](log-export-azure-monitor.md).

## Remove it all

<!-- include:start remove -->
> [!CAUTION]
> Deleting the D1 database deletes every link and its statistics. To keep the links, run `slingshot csv export --out links.csv --api-url https://links.example.com` first. One export holds at most 1000 links: use `--domain` or `--tag` to split a larger set.

Delete these, in this order:

1. The CLI sign-in: `slingshot logout --api-url https://links.example.com`.
1. The MCP server in your client. For Claude Code: `claude mcp remove slingshot`. In the Claude apps, remove the custom connector under **Settings** > **Connectors**. In VS Code, delete the `slingshot` entry from its MCP configuration.
1. The deploy switch, so that a later push does not deploy again: `gh variable delete CI_DEPLOY_ENABLED --repo <owner>/slingshot`.
1. Three DNS records per shortlink domain, in its zone: `_index._agents.go.example.com`, `_mcp._agents.go.example.com` and `_catalog._agents.go.example.com`. Delete the admin hostname's three records too, if you added them.
1. The custom domains of `slingshot-redirect` and `slingshot-admin`, under each Worker's **Settings** > **Domains & Routes**. Cloudflare keeps their certificates, which you can delete under **SSL/TLS** > **Edge Certificates** in each zone.
1. The Workers `slingshot-redirect` and `slingshot-admin`.
1. The D1 database `slingshot`.
1. The KV namespaces `slingshot-links` and `slingshot-oauth`.
1. The rate limiting rule in the admin hostname's zone.
1. The logs destination, if you created one.
1. The three Cloudflare API tokens.
1. The GitHub OAuth app or the Microsoft Entra app registration.
1. The fork, which also deletes its secrets.
<!-- include:end remove -->
