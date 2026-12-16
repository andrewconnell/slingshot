---
number: "0024"
title: DNS-AID records are written by domain attach after their documents answer 200
status: Accepted
approval_date: 2026-12-16
---

# DNS-AID records are written by domain attach after their documents answer 200

## Context

### Problem

Besides the well-known documents (ADR [0023](0023-agent-discovery-documents-are-one-ai-catalog-built-in-core.md)), the design has an agent find Slingshot through DNS: each shortlink domain gets three DNS-AID `_agents` records that point at the admin host and at the domain's AI catalog, authenticated by DNSSEC (issue [#8](https://github.com/andrewconnell/slingshot/issues/8)). Someone has to write those records in each shortlink zone, only once the documents they name answer, and someone has to check what an agent actually resolves.

### Current State

- `slingshot domain attach <host>` attaches a hostname to the redirect Worker as a Workers Custom Domain with the operator's own Cloudflare token (Zone > DNS > Edit among its permissions), saving and restoring the address records it replaces (ADR [0017](0017-cutover-verification-through-a-redirect-verify-hostname.md)). It had an empty `ATTACH_FOLLOW_UPS` seam for steps after the attach.
- The admin Worker holds no token that can change DNS or Workers (spec "Domains"). The admin host's own records live in the zone of the admin hostname, which its owner manages (by hand or through DNS-as-code), not in a Slingshot zone.
- `slingshot verify` probes shortlink domains with plain `GET`s and has no DNS client.

### Goals

1. Every shortlink domain carries the design's three records, written by the step that already holds a DNS-capable token.
1. Never advertise a document that does not answer `200`.
1. Never overwrite a record the operator put there.
1. One command that checks what an agent resolves: the records over DNS-over-HTTPS, DNSSEC validation, and every URL they name.

### Constraints & Considerations

- DNS-AID is `draft-mozleywilliams-dawn-dnsaid-00` (2026-11-02, expires 2027-05-06). `_index._agents.<domain>` SVCB is the organization index; its new SvcParamKeys (`proto`, `path`, `well-known`, `desc-ref`) have no IANA numbers yet, so a record carrying them cannot be written in wire form. Records SHOULD be DNSSEC-signed.
- The `_catalog` TXT is ARD's earlier DNS binding, which `andrewconnell.com` publishes and the design's table requires; no current draft defines it. ARD's current binding, `_entries._agents`, is not settled.
- Cloudflare's record API takes SVCB as `data: { priority, target, value }`, auto-quotes unquoted TXT content, and reports zone DNSSEC as `active`, `pending`, `pending-disabled` or `disabled`.
- Cloudflare's 1.1.1.1 DoH JSON API is rolling out presentation format for SVCB `data` (`1 target.example.com. alpn=h2`) and until then may answer RFC 3597 generic hex (`\# <len> <hex>`).
- Security: the operator's token stays in the operator's environment; the admin Worker holds no token that can change DNS or Workers (spec "Domains").

### Options Considered

**Option 1: records by hand from a runbook.**

- Summary: the operator adds the three records in the dashboard after the attach, following the README.
- Pros: no code.
- Cons: five domains times three records by hand; typos in SVCB values; nothing enforces the order rule.

**Option 2: the admin Worker writes the records when a domain is added.**

- Summary: the domain service calls the Cloudflare API.
- Pros: no operator step.
- Cons: rejected by the design: the admin Worker holds no token that can change DNS or Workers (spec "Domains"); and a domain is added long before its hostname is attached and serving, so the documents would not answer yet.

**Option 3: the CLI writes them as a `domain attach` follow-up (chosen).**

- Summary: after the attach, or on a host already attached, the follow-up checks for conflicts, waits for the documents, and creates the missing records with the operator's token.
- Pros: the token is already there; the attach is the moment the documents can start answering; a re-run finishes what is missing.
- Cons: the attach can now exit `1` after a successful attach when the documents are not up yet.

## Decision

| Item | Description |
| --- | --- |
| Chosen Solution | Option 3 |
| Rationale | The step that already holds a DNS-capable operator token, and already knows the zone, writes the records right after the hostname starts serving, and checks the documents first |
| Rejected Alternatives | Option 1 (error-prone, no order check); Option 2 (no DNS-capable token in the admin Worker, and a domain is added before it serves) |
| Key Assumptions | The Cloudflare record list returns a string `content` for SVCB records, and record create accepts `data.value` `alpn="h2,h3" port=443`; both are checked at the first cutover |
| Implementation Outline | `packages/core/src/discovery.ts` (`agentRecords`, `agentRecordValue`, `AGENT_SVCB_VALUE`); `packages/cli/src/discovery/attach.ts` (`AGENT_RECORDS_FOLLOW_UP`), `dns.ts` (SVCB parsing, `sameAgentRecord`, `resolveDoh`, `checkAgentRecord`), `documents.ts` (`adminHostnameOf`, `checkDocuments`), `verify.ts` (`verifyDiscovery`); `packages/cli/src/cloudflare/client.ts` (`getDnssecStatus`), `messages.ts`; `packages/cli/src/probe.ts` |
| Approval | Pending |

The rules:

- **Exactly the design's three records.** For shortlink hostname `<h>` and admin hostname `<admin>`: `_index._agents.<h>` and `_mcp._agents.<h>` SVCB `1 <admin>. alpn="h2,h3" port=443`, and `_catalog._agents.<h>` TXT `url=https://<h>/.well-known/ai-catalog.json`. `_index` and `_mcp` point at the admin host because the redirect Worker hosts no MCP server. `_entries._agents` and `_a2a` are not published.
- **Only registered SvcParamKeys.** `alpn` and `port` (RFC 9460). DNS-AID-00's keys have no IANA numbers yet.
- **Record shape.** TTL 3600, `proxied: false`, comment `Slingshot agent discovery`. SVCB is sent as `data: { priority: 1, target: '<admin>.', value: 'alpn="h2,h3" port=443' }`; TXT as `content` with the value in double quotes, so Cloudflare stores what was sent. Records are written only after their documents answer, so a short publish TTL buys nothing; a rollback takes effect within an hour.
- **Admin hostname from the API origin.** The records point at the hostname of `--api-url` / `SLINGSHOT_API_URL`, which every non-verification attach already resolves. Only an origin that is exactly `https://<hostname>`, with no port and a hostname the CLI accepts (not `localhost`, not an IP), is used (`adminHostnameOf`); otherwise the follow-up writes nothing and exits `1`. The follow-up does nothing for `--verification-host`.
- **Runs on every successful attach.** After `Attached …`, after `already attached` (a re-run on an attached host), and in `--dry-run`. `AttachFollowUp.run` returns an exit code and the first non-zero code ends `domain attach`.
- **DNSSEC: warn, never block, never enable.** The follow-up reads `GET /zones/{id}/dnssec` first. A status other than `active`, or a read Cloudflare refuses, prints a warning that names the dashboard path (DNS > Settings) and `slingshot verify --domain <h> --discovery`, and the records are still written. Any other failure (network, rate limit) ends the run like every other Cloudflare call; a re-run finishes the records. The CLI does not enable DNSSEC: activation needs a DS record at the registrar, which the CLI cannot add for a zone registered elsewhere, and the design makes it a one-time operator toggle per zone. The existing token can read the status, so no new permission is needed.
- **All-or-nothing conflict check, idempotent.** Each of the three names is listed. A record equal to the desired one counts as published: TTL and comment are ignored, TXT is compared on its unquoted text, and SVCB after normalizing quotes, a trailing dot, case and `alpn` order. Any other record at one of the names (a different SVCB, a CNAME, another TXT) is a conflict: nothing is written, each conflict is printed, and `domain attach` exits `1`. When all three are published it prints `already published` and exits `0`. A dry run prints `Would create …` for each missing record and checks no documents.
- **Order rule, with waiting.** Before creating anything, the follow-up GETs `https://<h>/.well-known/ai-catalog.json`, `https://<admin>/.well-known/ai-catalog.json`, `https://<admin>/.well-known/mcp/server-card.json`, and every entry `url` those catalogs list, each once. Each must answer `200` without a redirect (redirects are not followed); each catalog must be JSON with at least one entry, and every entry `url` must be on `https://<admin>/` (an entry with inline `data` and no `url` is skipped). It tries up to 12 times, 10 s apart (about two minutes, for a new Custom Domain's certificate), and prints one line on stderr when the first try fails and the wait starts. If any document still fails, nothing is written, each failing URL is printed with why, and it exits `1`: run the same `domain attach` again later. After the wait it lists the three names again and applies the conflict check to that listing, so a foreign record added during the wait writes nothing, and a record published meanwhile is not created again.
- **Creates in order, reports partial progress.** The missing records are created one at a time. A failure prints `Created <n> of <m> …` with the reason and exits `1`; a rate limit exits `3`. A re-run creates only what is still missing.
- **`slingshot verify --domain <h> --discovery`.** One of `--via`, `--live` or `--discovery`. It needs only the admin origin (`--api-url` / `SLINGSHOT_API_URL`, the same `https://<hostname>` rule, else exit `2`), no token, writes no archive file, and reads nothing from short.io. It resolves each record through `https://cloudflare-dns.com/dns-query?name=<n>&type=<SVCB|TXT>&do=1` (`accept: application/dns-json`, up to 3 attempts) and requires `Status` 0, an answer of the record's type equal to the desired record, and `AD: true` (`DNSSEC not validated` otherwise). An HTTP or parse failure at the resolver is `lookup failed`; a DNS status shows its own detail (`not found (NXDOMAIN)`, or `DNS status <n>`). It then runs the order rule's document checks once. One `PASS` or `FAIL` line per check, then a count; any failure exits `1`. Pointed at the admin host (`--domain <admin host>`) it checks that host's hand-managed records, in six checks instead of seven because the two catalogs are the same URL.
- **Both DoH data formats.** SVCB answers are parsed from presentation format (quoted or unquoted values) and from RFC 3597 `\# <len> <hex>` wire format, and both sides are normalized before the compare, so either format gives the same verdict. A wire key other than `alpn` (1) and `port` (3) is named `key<N>` with a hex value (wire key 2 shows as `key2`, not `no-default-alpn`); this never affects the published value, which uses only `alpn` and `port`. A `FAIL` line shows the first answer of the record's type, with control characters removed.
- **Rollback deletes the records.** Rolling a domain back to short.io (ADR 0017) also means deleting its three `_agents` records, because short.io answers `404` for `/.well-known/ai-catalog.json` and the `_catalog` record would then advertise a `404`.
- **The admin host's records are not written by Slingshot.** They live in the admin hostname's zone, which its owner manages, by hand or as DNS-as-code. `verify --discovery` checks them.

## Consequences

Positive Impacts:

- A shortlink domain gets its records in the same operator step that attaches it, and never before its documents answer.
- An operator's own record at an `_agents` name is never overwritten.
- A re-run of `domain attach` is safe at any point and finishes whatever is missing.
- One command shows what an agent resolves, with DNSSEC, for shortlink domains and the admin host alike.

Trade-Offs:

- At cutover, the replaced CNAME's TTL and a new certificate often outlast the two-minute wait, so `domain attach` commonly prints `were not published` and exits `1` after `Attached`. The attach itself succeeded; run the same command again after a few minutes.
- `--dry-run` reads the DNSSEC status and lists the `_agents` names, but checks no documents.
- Every HTTP or parse failure at the resolver looks the same (`lookup failed`): a rate limit cannot be told from a resolver outage. A DNS status such as NXDOMAIN shows its own detail.
- The `_catalog` TXT follows a binding no current draft defines.

Risks & Mitigations:

- DNSSEC is off on a shortlink zone → `domain attach` warns and `verify --discovery` fails with `DNSSEC not validated` until the zone validates; the runbook enables DNSSEC per zone before cutover, because `active` waits on the registrar's DS record.
- The redirect Worker's `CLOUDFLARE_WORKER_ADMIN_HOSTNAME` is empty or names another admin host → the shortlink catalog answers `404` or lists entries on the wrong host, and both the follow-up and `verify --discovery` refuse it.
- Cloudflare's record API behaves differently from its docs for SVCB (no string `content` in the list, or `data.value` refused) → only the Cloudflare API can show it, so it is checked read-only at the first cutover; a failure there writes nothing wrong (a listing without a string `content` stops the follow-up with `Cloudflare sent an answer in an unexpected shape.` before any write, a listed SVCB the CLI cannot parse is a conflict, and a refused create stops with `Created <n> of <m>`).
- A domain is rolled back to short.io and keeps its records → the CLI README's Rollback section says to delete them.

Follow-Up Actions:

- At the first cutover, check that the Cloudflare record list returns a string `content` for the SVCB records and that create accepted `data.value` `alpn="h2,h3" port=443` (read-only: `verify --discovery` and the dashboard).
- Publish `_entries._agents` SVCB once ARD's DNS binding settles.
- Use richer SVCB keys (`proto`, `path`, `well-known`, `desc-ref`) once IANA assigns them numbers.
- When Zonekeeper manages the shortlink zones, it declares these records too.

## References

- Issue: [#8](https://github.com/andrewconnell/slingshot/issues/8)
- PR: [#28](https://github.com/andrewconnell/slingshot/pull/28)
- Design: `docs/superpowers/specs/issue-1066-20261212-slingshot-shortlinks-design.md` (sections "Agent discovery", "Domains", "Cutover, per domain", "Calls I made")
- Code: `packages/core/src/discovery.ts`, `packages/cli/src/discovery/`, `packages/cli/src/commands/domain-attach.ts`, `packages/cli/src/commands/verify.ts`, `packages/cli/src/cloudflare/client.ts`
- Related ADRs: [0011](0011-shortlink-hostnames-are-custom-domains-outside-wrangler-config.md), [0017](0017-cutover-verification-through-a-redirect-verify-hostname.md), [0023](0023-agent-discovery-documents-are-one-ai-catalog-built-in-core.md)
