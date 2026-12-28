# @andrewconnell/slingshot-cli

The `slingshot` command moves shortlink domains from short.io to Slingshot without breaking a link: a read-only inventory, an idempotent link import, a resumable click history import, a status-and-`Location` cutover check, and the step that attaches a domain to the redirect Worker. It also exports links as CSV, applies an edited CSV after a dry run, and writes and checks the DNS-AID records that let an agent find Slingshot from a shortlink domain. The design is in ADRs [0016](../../docs/adrs/0016-short-io-migration-runs-through-an-archived-idempotent-cli.md), [0017](../../docs/adrs/0017-cutover-verification-through-a-redirect-verify-hostname.md), [0018](../../docs/adrs/0018-cli-ships-as-an-esbuild-bundle-published-by-oidc-on-release.md) and [0024](../../docs/adrs/0024-dns-aid-records-are-written-by-domain-attach-after-their-documents-answer-200.md).

The CLI talks to the Slingshot REST API, short.io and the Cloudflare API. `verify` also sends plain `GET`s to each shortlink domain and to the verify hostname. `domain attach` and `verify --discovery` also send plain `GET`s for the AI catalogs and the documents they list, on the shortlink domain and the admin host, and `verify --discovery` resolves DNS records through Cloudflare's DNS-over-HTTPS resolver at `cloudflare-dns.com`. `login` and `logout` also call the admin Worker's OAuth endpoints, and `login` listens on `127.0.0.1` for the browser's redirect. It talks to nothing else. It has no runtime dependencies: `dist/slingshot.mjs` is one esbuild bundle.

## Install and run

Node.js `>=22.19.0 <23` or `>=24.2.0`.

```shell
npm install -g @andrewconnell/slingshot-cli
slingshot --version
```

From a clone of the repo:

```shell
npm run build -w packages/cli
node packages/cli/dist/slingshot.mjs --version
```

## Sign in

A command that calls Slingshot authenticates in one of two ways:

| Way | For | How |
| --- | --- | --- |
| Sign-in | A person at their own computer | `slingshot login --api-url https://links.example.com` |
| API token | Scripts, CI and SSH sessions | Set `SLINGSHOT_API_TOKEN` to a token from the admin Worker, see [`packages/admin/README.md`](../admin/README.md#api-tokens) |

`SLINGSHOT_API_TOKEN` wins when it is set: commands use it, and read no stored sign-in.

`slingshot login` opens your browser on the admin Worker's sign-in, with the same identities and allow-list as any other sign-in, and waits five minutes. `--no-browser` prints the URL instead of opening it. The browser must run on the same computer as the CLI, because the sign-in comes back to `127.0.0.1`, so use an API token over SSH. No other command opens a browser.

Any command renews the session when it needs to, and rewrites the credentials file. A session lasts at most 30 days, then you sign in again. `slingshot logout` ends it and removes it from the computer.

Sessions are stored per admin origin in `credentials.json`. Commands still need the origin, from `--api-url` or `SLINGSHOT_API_URL`.

| System | File |
| --- | --- |
| macOS, Linux | `~/.config/slingshot/credentials.json` |
| Windows | `%APPDATA%\slingshot\credentials.json` |
| Any, with `XDG_CONFIG_HOME` set to an absolute path | `$XDG_CONFIG_HOME/slingshot/credentials.json` |

The file holds live tokens: never share or commit it. On macOS and Linux the CLI creates it as `0600` in a `0700` directory. On Windows it has the permissions of the directory it is in.

## Commands

Every command exits with a code from the [exit codes](#exit-codes) table. Migration files are written to the [archive](#archive). `login` and `logout` write only the [credentials file](#sign-in).

| Command | What it does | Writes to |
| --- | --- | --- |
| `login [--api-url <url>] [--no-browser]` | Signs in through the browser. See [Sign in](#sign-in) | the credentials file |
| `logout [--api-url <url>]` | Ends the sign-in and removes it from this computer. Exit `1` when the Worker could not be told; the stored sign-in is removed all the same | the credentials file |
| `whoami [--api-url <url>]` | Checks the sign-in or API token and prints the account | nothing |
| `inventory [--domain <host>]...` | Read-only. Lists slugs the routing rules would misread and short.io features Slingshot lacks. Prints progress on stderr. Exit `1` on any finding | the archive only |
| `import-links --domain <host> [--og fetch\|skip] [--dry-run]` | Creates or updates Slingshot links, keyed by short.io id. A second run writes only what changed | Slingshot links, the archive |
| `probe-history --link <idString>` | Fetches one link's short.io statistics and checks they hold a daily series | the archive only |
| `import-history --domain <host> [--breakdowns-only] [--refresh] [--interval-ms <n>]` | Imports click history for imported links. Needs a passing probe, unless `--breakdowns-only`. Resumable | Slingshot history, the archive |
| `verify --domain <host> --via <verify host>` | Before cutover: lists the domain's short.io links, records short.io's answers for every short.io slug and every imported slug, and compares them with Slingshot's through the verify hostname | the archive only |
| `verify --domain <host> --live` | After cutover: compares the live domain with the recorded answers | the archive only |
| `verify --domain <host> --discovery` | Checks the domain's DNS-AID records over DNS-over-HTTPS, their DNSSEC validation, and every document they name. See [agent discovery records](#agent-discovery-records) | nothing |
| `domain attach <host> [--replace-records] [--dry-run] [--verification-host]` | Attaches a hostname to the `slingshot-redirect` Worker as a Custom Domain, then creates its missing DNS-AID records once the documents they name answer `200` (not for `--verification-host`). See [agent discovery records](#agent-discovery-records) | Cloudflare, the archive |
| `csv export --out <file> [--domain <host>] [--tag <tag>] [--q <text>]` | Exports the matching links (at most 1000) as CSV. See [Edit links as CSV](#edit-links-as-csv) | `<file>` |
| `csv dry-run <file>` | Plans an edited CSV and prints the diff and the confirm command. Exit `1` when any row has an error | nothing (the plan is stored by the API) |
| `csv confirm <planId> <digest>` | Applies the plan a dry run printed. Exit `1` when any row is refused | Slingshot links |
| `help`, `--version` | Usage and version | nothing |

Options shared by most commands:

| Option | Meaning |
| --- | --- |
| `--archive-dir <dir>` | The archive directory. Default `./slingshot-archive` |
| `--api-url <origin>` | The admin origin, such as `https://links.example.com`. `https` only, `http` for `localhost` and `127.0.0.1`. Falls back to `SLINGSHOT_API_URL` |
| `--interval-ms <n>` | Minimum gap between short.io statistics requests (`import-history`, default `1100`) or between verify probes (`verify`, default `100`) |
| `--account-id <id>` | Cloudflare account id for `domain attach`. Falls back to `CLOUDFLARE_ACCOUNT_ID` |

## Environment

The keys and tokens you supply come only from the environment. There is no `--token` or `--api-key` flag, because a flag value lands in shell history and shows in `ps`. A missing one exits `2`, and so does a command that calls Slingshot with neither `SLINGSHOT_API_TOKEN` nor a [sign-in](#sign-in).

| Variable | Used by | Notes |
| --- | --- | --- |
| `SLINGSHOT_API_URL` | every command that calls Slingshot, `verify --discovery` | The admin origin. `--api-url` wins. `verify --discovery` needs only this, no token or sign-in. `domain attach` and `verify --discovery` take the admin hostname of the DNS-AID records from it, so there it must be exactly `https://<hostname>` |
| `SLINGSHOT_API_TOKEN` | every command that calls Slingshot | An API token (`slt_...`) from the admin Worker, see [`packages/admin/README.md`](../admin/README.md). For scripts and CI. It wins over a [sign-in](#sign-in), which a person can use instead |
| `SHORT_IO_API_KEY` | `inventory`, `import-links`, `probe-history`, `import-history`, `verify --via` | A short.io secret API key. `verify --live` does not need it |
| `CLOUDFLARE_API_TOKEN` | `domain attach` | The operator's own token, never the CI deploy token. Permissions: Account > Workers Scripts > Edit, Zone > Zone > Read, Zone > DNS > Edit, Zone > Workers Routes > Edit. The same token writes the DNS-AID records and reads the zone's DNSSEC status |
| `CLOUDFLARE_ACCOUNT_ID` | `domain attach` | The account that owns the zone. `--account-id` wins |

Set a secret without it reaching shell history:

```shell
read -rs SLINGSHOT_API_TOKEN && export SLINGSHOT_API_TOKEN
read -rs SHORT_IO_API_KEY && export SHORT_IO_API_KEY
read -rs CLOUDFLARE_API_TOKEN && export CLOUDFLARE_API_TOKEN
```

A password manager's environment injection works as well. The CLI never prints a token or API key.

## Edit links as CSV

`slingshot csv` edits many links in a spreadsheet through the REST API, in three steps: export, dry run, confirm. Nothing is written to the links before `csv confirm`. The columns, the format, the limits, the row errors and what Excel and Google Sheets do to a file are in [`packages/admin/README.md`](../admin/README.md#bulk-edit-by-csv). The design is in ADR [0022](../../docs/adrs/0022-csv-bulk-edit-format-and-apply.md).

```console
$ slingshot csv export --domain go.example.net --out links.csv
Wrote links.csv (2311 bytes).
$ slingshot csv dry-run links.csv
Row 3  https://go.example.net/launch  title: Launch -> Launch day
Row 3  https://go.example.net/launch  tags: news -> 2026|news
Row 5  error  stale (updated_at): The link changed after the export. Export it again.
Row 7  new  https://go.example.net/spring  destination: https://www.example.com/spring
Row 7  new  https://go.example.net/spring  title: Spring sale
Dry run: 2 changes on 1 link, 1 new link, 1 error, 3 unchanged. Nothing was written.
To apply: slingshot csv confirm <planId> <digest>
The plan expires at 2026-12-13T10:15:00.000Z.
$ slingshot csv confirm <planId> <digest>
Applied: Row 3 https://go.example.net/launch
Applied: Row 7 https://go.example.net/spring
Applied 2, refused 0.
```

1. `csv export` writes the links that `--domain`, `--tag` and `--q` match (all three optional, combined with AND) to `--out`, byte for byte, byte order mark included. More than 1000 matches is refused: narrow the filters.
1. Edit the file. Keep the `id` and `updated_at` columns, and add rows with an empty `id` for new links. In Excel, save as **CSV UTF-8 (Comma delimited)**.
1. `csv dry-run` sends the whole file and prints, in row order, one line per changed field, one line per field of a new link (its destination, title, tags and any other cell you filled; the domain and slug are in its short URL, or in `random slug on <domain>` when the slug is empty), and one line per refused row. A value with a line break or another control character, or one that starts with `"`, is printed as a JSON string, so every value stays on its line. Then it prints a summary and, only when the plan has something to apply, the exact `csv confirm` command and the plan's expiry. It exits `1` when any row has an error; the other rows are still in the plan. A file longer than 1,048,576 characters exits `2` before any call: split it. Check every line before you confirm, especially `slug` changes, which is how a spreadsheet's rewrite of `007` to `7` shows up.
1. `csv confirm` applies the plan within 15 minutes of the dry run. It prints each applied and refused row, and exits `1` when any row is refused (for example `changed`, when the link was edited after the dry run). A plan is applied once: a second confirm answers `plan_applied`.

`export`, `dry-run` and `confirm` all take `--api-url` like the other commands. An API refusal of the whole request (`invalid_csv`, `too_many_rows`, `too_many_changes`, `too_many_fetches`, `plan_expired`, `plan_applied`, `digest_mismatch`) prints its message on stderr and exits `1`.

A confirm can take about two minutes, and `csv confirm` sends it once and waits up to 180 s. If it stops waiting (`could not reach <host>`), or the API answers with a server error, some rows may have been applied. `csv confirm` then prints the error, says so, and exits `1`. Run `csv dry-run` on the same file to see what it did: a row whose change applied now shows as `stale`, and a new link with a slug now shows as `slug_taken`. A new link with an empty slug now shows as `possible_duplicate`, because the domain has a link with the same destination and UTM values. To create another such link on purpose, give the row a slug.

## Agent discovery records

`domain attach` writes the DNS-AID records that let an agent find the MCP server and the REST API from a shortlink domain, with the same `CLOUDFLARE_API_TOKEN`. It does this after every successful attach, including on a host that is already attached, so running `slingshot domain attach <host>` again creates any record that is missing. It writes none for `--verification-host`. The design is in ADR [0024](../../docs/adrs/0024-dns-aid-records-are-written-by-domain-attach-after-their-documents-answer-200.md), and the catalog the records name in ADR [0023](../../docs/adrs/0023-agent-discovery-documents-are-one-ai-catalog-built-in-core.md).

For `b.example.test` with the admin origin `https://links.example.com`:

| Name | Type | Value |
| --- | --- | --- |
| `_index._agents.b.example.test` | SVCB | `1 links.example.com. alpn="h2,h3" port=443` |
| `_mcp._agents.b.example.test` | SVCB | `1 links.example.com. alpn="h2,h3" port=443` |
| `_catalog._agents.b.example.test` | TXT | `url=https://b.example.test/.well-known/ai-catalog.json` |

Each record has TTL 3600, is not proxied, and carries the comment `Slingshot agent discovery`. The admin hostname comes from `--api-url` or `SLINGSHOT_API_URL`, which must be exactly `https://<hostname>`: no port, no path, not `localhost` and not an IP address. Otherwise no record is written and the command exits `1`. The admin host's own records are not written by the CLI; see [`packages/admin/README.md`](../admin/README.md#agent-discovery).

- **Order.** Before it creates a record, the CLI sends a `GET` for each document the records name: the AI catalog on the domain and on the admin host, the admin host's MCP server card, and every URL the catalogs list. Each must answer `200` without a redirect, and every catalog entry must be on the admin host. It tries up to 12 times, 10 seconds apart, about two minutes while a new Custom Domain gets its certificate. When the first try fails, it prints `Waiting up to 2 minutes for the agent discovery documents of <host> to answer 200.` on stderr, once. If a document still fails, it writes nothing, prints each failing URL and why, and exits `1`. Run the same `domain attach` again once they answer. After the wait it lists the three names again, so a record added during the wait counts like one found before it: a conflict writes nothing, and a record that is now published is not created again.
- **Existing records.** A record equal to the one the CLI would write is left alone. TTL and comment are ignored, and so are quotes, a trailing dot, case and the order of `alpn` values. Any other record at one of the three names (a different SVCB, a CNAME, another TXT) is a conflict: the CLI writes nothing, prints each conflicting record, and exits `1`. Fix or delete them in the Cloudflare dashboard, then run the command again. When all three records already exist, it prints `Agent discovery records for <host> are already published.`
- **Dry run.** `--dry-run` reads the DNSSEC status and the existing records, and prints `Would create …` for each missing record. It checks no documents.
- **DNSSEC.** Before it writes, the CLI reads the zone's DNSSEC status and warns when it is not `active`, or when Cloudflare refuses the read. It still writes the records. The CLI never turns DNSSEC on: activation needs a DS record at the domain's registrar, which the CLI cannot add for a zone registered elsewhere, so it is a one-time operator step per zone. Turn it on in the Cloudflare dashboard (the zone's DNS > Settings), then add the DS record Cloudflare shows at the registrar if the domain is not registered with Cloudflare. Reading the status needs no permission beyond the token's existing ones.
- **Partial writes.** The records are created one at a time. A failure prints how many were created and why, and exits `1`, or `3` on a rate limit. Run the same command again to finish.
- **Rollback.** When a domain goes back to short.io, delete its three `_agents` records. See [rollback](#rollback).

### Check the records

`slingshot verify --domain <host> --discovery` checks what an agent finds. It resolves the three records through Cloudflare's DNS-over-HTTPS resolver (`https://cloudflare-dns.com/dns-query`, with DNSSEC data requested) and requires each to exist, to equal the record `domain attach` writes, and to be DNSSEC-validated (`AD` set). Then it runs the document checks above once. It needs `SLINGSHOT_API_URL` or `--api-url` (the same `https://<hostname>` rule, otherwise exit `2`) and no token or sign-in, reads nothing from short.io, and writes no file. It prints one `PASS` or `FAIL` line per check and a count, and exits `1` on any failure.

> [!WARNING]
> Do not run `--discovery` before `domain attach` has written the records. An early run makes public resolvers such as `1.1.1.1` cache a negative answer for the `_agents` names, for up to the zone's SOA minimum (30 minutes on Cloudflare). Until it expires, `--discovery` keeps failing although the records exist.

```console
$ slingshot verify --domain b.example.test --discovery
PASS SVCB _index._agents.b.example.test: 1 links.example.com. alpn="h2,h3" port=443 (DNSSEC validated)
PASS SVCB _mcp._agents.b.example.test: 1 links.example.com. alpn="h2,h3" port=443 (DNSSEC validated)
PASS TXT _catalog._agents.b.example.test: url=https://b.example.test/.well-known/ai-catalog.json (DNSSEC validated)
PASS GET https://b.example.test/.well-known/ai-catalog.json: 200
PASS GET https://links.example.com/.well-known/ai-catalog.json: 200
PASS GET https://links.example.com/.well-known/mcp/server-card.json: 200
PASS GET https://links.example.com/openapi.json: 200
b.example.test: 7 checks, 0 failures.
```

- A record that exists but is not validated fails with `DNSSEC not validated` until DNSSEC is active on the zone.
- The resolver answers SVCB records either in presentation form or in RFC 3597 generic hex (`\# <len> <hex>`). Both are parsed and compared the same way.
- An HTTP or parse failure at the resolver, a rate limit included, shows as `lookup failed`. A DNS status shows its own detail: `not found (NXDOMAIN)`, or `DNS status <n>` for any other.
- Point it at the admin host (`--domain links.example.com`) to check that host's own records. It makes six checks there, because both catalogs are the same URL.

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | The command finished and found nothing to report |
| `1` | The command ran and found problems: findings, mismatches, skipped links (other than short.io's root and catch-all links) or failed links, CSV rows with errors or refused, DNS-AID records not published or failed discovery checks, or a failed request |
| `2` | Usage or configuration error: a bad flag, a missing secret or sign-in, a bad hostname |
| `3` | Stopped by rate limiting. Run the same command again later to resume. `verify` starts again from the first slug |

## Archive

Everything the CLI keeps from a migration goes in one directory, `./slingshot-archive` by default. This repo's `.gitignore` covers `slingshot-archive/`; anywhere else, keep it out of version control yourself. Never commit or share it. It holds short.io link objects as short.io sent them, which can include a protected link's `password` field and the owner's email. The CLI creates directories as `0700` and writes files as `0600`, atomically (a file appears whole or not at all). A directory that already exists keeps its mode, so if you create the archive directory yourself, use `mkdir -m 700`. Keep the archive private.

| File | Written by | Holds |
| --- | --- | --- |
| `shortio-domains.json` | `inventory` | short.io's domain list |
| `inventory.json` | `inventory` | The findings report |
| `history-probe.json`, `probe-stats-<idString>.json` | `probe-history` | The probe result and the raw statistics |
| `<host>/shortio-links.json` | `inventory`, `import-links` | Raw short.io links, written before anything uses them |
| `<host>/shortio-targeting.json` | `inventory` | Country and region rules per link |
| `<host>/import-report.json` | `import-links` | Outcome per link, warnings, orphans |
| `<host>/stats/<idString>.json` | `import-history` | Raw statistics per link, including data Slingshot does not keep |
| `<host>/history-checkpoint.json` | `import-history` | Links done, written after each link |
| `<host>/history-report.json` | `import-history` | Failures, total mismatches, rows and days cut |
| `<host>/verify-expected.json` | `verify --via` | short.io's recorded answers. The previous one is kept as `verify-expected.previous.json` |
| `<host>/verify-report-via.json`, `<host>/verify-report-live.json` | `verify` | One report per mode |
| `<host>/dns-records-before-attach-<timestamp>.json` | `domain attach --replace-records` | The records deleted by one run |

## Cutover runbook

Run this once per domain, except the steps marked "once for all domains". Run `inventory` for every domain you are cutting over first.

1. `slingshot whoami` confirms the API URL and the sign-in or token.
1. `slingshot inventory --domain b.example.test`, with `--domain` repeated for each domain you are cutting over. Without `--domain` it reads every short.io domain. It makes two short.io calls per link, one after the other, so several thousand links can take half an hour or more; it prints a running count on stderr. It exits `1` when anything is reported. Work through every finding before you import:
   - A slug finding (a slug the routing rules would misread): fix the routing first, or accept that the slug stops working at cutover.
   - A feature finding (a short.io feature Slingshot lacks): change the link on short.io, or accept that it imports as a plain redirect with a warning. An accepted feature keeps `inventory` at exit `1`.
   - A link the import will skip (see [what the import skips](#what-the-import-skips)): plan to handle it by hand before cutover.
   - short.io's root link (empty slug) and catch-all link (`*`) are always listed as slug findings and keep `inventory` at exit `1`. They need no routing fix: set the domain's `rootDestination` and a redirect `fallback` to their destinations in the next step.

   Check the first real inventory for `unparsable-date`: an empty-string date from short.io counts as unparsable.
1. Create the Slingshot domain. `curl` cannot use a stored sign-in, so this needs `SLINGSHOT_API_TOKEN`:

   ```shell
   curl -X POST https://links.example.com/api/domains \
     -H "Authorization: Bearer $SLINGSHOT_API_TOKEN" \
     -H "Content-Type: application/json" \
     -d '{"hostname":"b.example.test","rootDestination":"https://www.example.com","fallback":{"kind":"redirect","url":"https://www.example.com"}}'
   ```

1. Once per zone, well before cutover: turn on DNSSEC for the domain's zone if it is not on (Cloudflare dashboard, the zone's DNS > Settings), and add the DS record Cloudflare shows at the registrar if the domain is registered elsewhere. DNSSEC goes `active` only after the registrar publishes the DS record, which can take hours. Agents treat the domain's DNS-AID records as unvalidated without it, and `verify --discovery` fails until it is active.
1. `slingshot import-links --domain b.example.test`. Add `--dry-run` to preview. See [what the import skips](#what-the-import-skips).
1. `slingshot probe-history --link <idString>` once, on a link with clicks. Take the `idString` from `<host>/import-report.json`, which lists one per link, or from `<host>/shortio-links.json`. It checks that short.io returns a daily series. If it finds none, use `import-history --breakdowns-only`, which imports breakdowns and leaves daily series out.
1. `slingshot import-history --domain b.example.test`. Exit `3` means short.io rate limited the run: run the same command again later. See [history](#history).
1. Once for all domains: set the verify hostname.
   1. Set the GitHub secret `CLOUDFLARE_WORKER_REDIRECT_VERIFY_HOSTNAME` to a hostname you control that is not a shortlink domain, for example `verify.example.test`: `gh secret set CLOUDFLARE_WORKER_REDIRECT_VERIFY_HOSTNAME --repo <owner>/slingshot`. `<owner>` is the GitHub account that holds the repo.
   1. Run a redirect deploy on `main`: `gh workflow run deploy-slingshot-redirect.yml -f force=true`. The secret reaches the Worker only through a deploy. `force=true` bypasses the release gate (ADR [0003](../../docs/adrs/0003-release-gated-deploys.md)) and deploys whatever is on `main`, unreleased commits included: make sure `main` holds nothing you do not want live, or cut a release first.
   1. `slingshot domain attach verify.example.test --verification-host`. It refuses a hostname that is a Slingshot domain when it can call the API: with `--api-url` or `SLINGSHOT_API_URL` set, and either `SLINGSHOT_API_TOKEN` or a stored sign-in. A stored sign-in is not found without the URL, and with neither the URL nor a token the check is skipped.
1. `slingshot verify --domain b.example.test --via verify.example.test` until it reports no mismatch, or only ones you accept (see [verify](#verify)). If `inventory` lists `domain-tracking-integration` for the domain, clear its tracking fields in short.io first (see [verify](#verify)). Run `--via` only before DNS moves. It sends one `GET` per slug to short.io, which short.io may count as a click, so these probes can appear in short.io's counts and in the history a later `--refresh` imports.
1. Right before cutover, run `import-links` again, then `import-history --refresh` to top up counts, then `verify --via` once more. The top-up runs first so the final probes do not land in the imported counts. The last `--via` refreshes `verify-expected.json` with the newest links. Cut over only when `import-links` exits `0` without a warning about the root or catch-all link (see [what the import skips](#what-the-import-skips)), or after you have handled every skipped and failed link by hand, and when `verify --via` reports no mismatch you have not accepted. `verify --via` reports each skipped or failed link as a mismatch, except a root or catch-all link whose answers match.
1. `slingshot domain attach b.example.test --replace-records`. This is the cutover. It saves the address records it deletes and restores them itself if the attach fails. After `Attached`, it creates the domain's [agent discovery records](#agent-discovery-records) once the documents they name answer `200`. Right after a cutover the old CNAME's TTL and the new certificate often outlast its two-minute wait, so `Agent discovery records for b.example.test were not published` after `Attached` is expected: the attach succeeded. Run `slingshot domain attach b.example.test` again after a few minutes, until it prints `Created …` for the records or `already published`. A local resolver, such as a home router, can keep the old short.io CNAME for its full TTL, so the wait can time out on your machine although the domain is already cut over. If it keeps timing out, wait out that TTL and run the command again.
1. Confirm DNS has moved before `--live`: the Custom Domain shows Active on the `slingshot-redirect` Worker's Domains & Routes in the Cloudflare dashboard, and both `dig +short b.example.test @1.1.1.1` and `dig +short b.example.test` (your own resolver, which `--live` uses) return Cloudflare addresses, not short.io's CNAME or the addresses in the `dns-records-before-attach-<timestamp>.json` snapshot. If your resolver still answers with short.io, wait out the old records' TTL.
1. `slingshot verify --domain b.example.test --live`. Its probes reach the redirect Worker and are recorded as bot events. A `--live` run before DNS moves compares short.io with itself and passes, or fails on every link recorded from a tracking page. Either way it writes the live report, which then blocks `--via` and `import-links`.
1. `slingshot verify --domain b.example.test --discovery`, but only after `domain attach` has printed `Created …` for the records or `already published` (see [check the records](#check-the-records) for why). Every check must pass. A `DNSSEC not validated` failure clears once DNSSEC is active on the zone.
1. After the first cutover only, check [ADR 0011](../../docs/adrs/0011-shortlink-hostnames-are-custom-domains-outside-wrangler-config.md)'s assumption: run a redirect deploy, then `slingshot domain attach b.example.test` must print `already attached` and `Agent discovery records for b.example.test are already published.`, and `verify --live` must stay clean. The second line, with a passing `verify --discovery`, also confirms what the CLI's tests could not check against the real Cloudflare API: that the DNS record list returns the SVCB records' `content` as a string the CLI can compare, and that Cloudflare stored the SVCB `data.value` `alpn="h2,h3" port=443` as sent. If it reports a conflict on the `_index` or `_mcp` record it wrote, or an answer in an unexpected shape, open an issue: the CLI's record compare needs a fix, and the records themselves are fine when `verify --discovery` passes.
1. After the last domain, delete the secret (`gh secret delete CLOUDFLARE_WORKER_REDIRECT_VERIFY_HOSTNAME --repo <owner>/slingshot`), run a redirect deploy, and delete the verify hostname's Custom Domain in the dashboard.

> [!WARNING]
> The verify hostname must never be a live shortlink domain: its visitors would get `404` for every slug. Verify requests can also write the real host's KV entry. Keep the secret unset outside cutovers.

### What the import skips

`import-links` skips a link and exits `1` when it has no slug, an invalid slug, a non-http destination, an unparsable date (`unparsable-date`), a password, or a special page. A skipped link is not on Slingshot and answers `404` after cutover unless you handle it by hand first. A skipped link that an earlier import created stays served by Slingshot, and the console says so.

Two short.io links are skipped without causing exit `1`, because the Slingshot domain's settings serve them:

| short.io link | Slug | Served by |
| --- | --- | --- |
| Root link | empty | `rootDestination`, or a redirect `fallback` when it is not set |
| Catch-all link | `*` | a redirect `fallback` |

They still count as skipped in the summary and in `import-report.json`. If the domain has no setting that serves one of them, `import-links` prints a warning on stderr. Set it to the link's destination on short.io before cutover. The exit code is still `1` when Slingshot serves an earlier import of the same short.io link under another slug.

A link with a `redirectType` Slingshot does not support (`redirect-type-unsupported`) imports as `302` with a warning, and `inventory` flags it. Other features Slingshot lacks import as a plain redirect and show as warnings in `import-report.json`.

### History

- If your [sign-in](#sign-in) ends during a run, `import-history` stops, keeps the finished links in the checkpoint and exits `1`. Sign in again and run the same command.
- `--breakdowns-only` sends no daily series, so the API keeps a link's imported daily clicks, with or without the checkpoint.
- `<host>/history-checkpoint.json` is how a stopped run resumes and where the report's per-link lists come from. Without it, the next run starts again from the first link.
- `--refresh` imports finished links again: the top-up before cutover. An interrupted `--refresh` starts again from the first link.
- A permanent `403` from short.io statistics on one link stops that domain at that link.
- `--breakdowns-only --refresh` skips links that were imported with daily clicks.
- Per-link totals that differ from the imported daily clicks, and rows or days cut at the API limits, are listed in `history-report.json`.

### Verify

- `verify --via` refuses once a live report exists, because after cutover the domain answers from Slingshot and a new recording would hold Slingshot's own answers. Delete `<host>/verify-report-live.json` to record again on purpose.
- `--via` checks every slug short.io lists for the domain as well as every imported slug. A short.io slug without an imported Slingshot link (skipped, failed, created on short.io after the import, or held by a link created in Slingshot) is a mismatch with the hint `no imported Slingshot link`, even when both answers agree. The exceptions are short.io's root link (printed as `(root)`) and catch-all link (`*`), which the domain's `rootDestination` and `fallback` serve: they match when the answers match. Slingshot answers both with `302`, so a short.io `301`, `307` or `308` is a mismatch: change the link's redirect type on short.io, or accept the mismatch. A short.io link that cannot be parsed or has no slug is reported and exits `1`. The recording holds every slug checked, so `--live` checks them too.
- The compare is strict: status and the raw `Location`, with two accepted differences, query order and tracking pages. Each has its own count in the output and its own slug list in the report. A mismatch that differs only in percent-encoding gets a hint and still counts.
- **Query order.** Parameters with different keys may be in a different order, because the redirect Worker appends a link's UTM parameters in a fixed order. Repeated keys must keep their order, and each parameter's text must be equal.
- **Tracking pages.** When a short.io domain has a tracking integration on (Google Analytics, Google Tag Manager, Facebook Pixel, AdRoll, TikTok), short.io answers each link with a `200` HTML page that redirects with `<meta http-equiv="refresh">`. `--via` records that URL, and any `301`, `302`, `307` or `308` from Slingshot to the same URL matches. The page hides short.io's redirect status, so `verify` cannot check it. To check it, clear the domain's tracking fields in short.io before `--via`. The migration loses the integration in any case. `inventory` and `verify --via` warn about such a domain.
- **Unusable answers.** A failed request, a lasting `429`, or a short.io `200` page without a redirect is an error and always a mismatch. When more than half of short.io's answers are errors, `--via` keeps the earlier `verify-expected.json`, writes only the report, and exits `1`.
- **Rate limits.** A `429` is retried up to 4 times in all, after `Retry-After` or else 30, 60 and 120 seconds. After 3 slugs in a row that stay limited, the run stops, writes nothing and exits `3`. The next run starts again from the first slug. For a domain with thousands of links, raise `--interval-ms` above the default `100`.
- `import-links` also refuses once a live report exists (exit `2`): after cutover Slingshot holds the newer edits, and an import would overwrite them with short.io's stale values. Delete `<host>/verify-report-live.json` to import again on purpose.
- `--live` reports a slug that has no recorded answer as `not recorded`. Check it by hand against short.io.

### Rollback

1. Delete the host's three agent discovery records (`_index._agents.<host>`, `_mcp._agents.<host>`, `_catalog._agents.<host>`) in the dashboard. Once the host points at short.io again, short.io answers `404` for `/.well-known/ai-catalog.json`, and the records would advertise that `404`. A later `domain attach` writes them again.
1. Delete the Custom Domain in the Cloudflare dashboard. The CLI has no detach command.
1. Restore every record across all of the host's `dns-records-before-attach-*.json` snapshots since the last clean attach, deduplicated.

Each `domain attach --replace-records` run writes a new `dns-records-before-attach-<timestamp>.json` and prints its path before it deletes anything, so a re-run never replaces records an earlier run saved. A rate limit during the attach restores the records and exits `3` with "nothing changed": run the same command again later.
