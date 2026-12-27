---
number: "0017"
title: Cutover verification through a redirect verify hostname
status: Accepted
approval_date: 2026-12-13
---

# Cutover verification through a redirect verify hostname

## Context

### Problem

Before a domain's DNS moves, the operator must prove that Slingshot answers every slug on short.io exactly as short.io does. The domain still points at short.io, and the redirect Worker has no `workers.dev` URL, so there is nothing to send the request to.

### Current State

- Cloudflare routes a request by its `Host`, so a request cannot reach the Worker as a domain whose DNS points elsewhere.
- Shortlink hostnames are Workers Custom Domains attached outside Wrangler config (ADR [0011](0011-shortlink-hostnames-are-custom-domains-outside-wrangler-config.md)).
- The redirect Worker looks up KV, then D1, and records one event per click.
- After cutover, the domain answers from Slingshot, so short.io's answers cannot be fetched from it any more.

### Goals

1. Compare status and `Location` for every slug on short.io and every imported slug before cutover.
1. Leave real traffic, real caches and real analytics untouched by verification.
1. Re-check the live domain after cutover against what short.io answered before.
1. Leave the operator a safe way back if the attach goes wrong.

### Constraints & Considerations

- Security: the verify hostname reveals nothing a slug does not already reveal, because links are public redirects.
- Technology: a hostname is instance data, so the setting is a GitHub secret passed with `--var`, like the admin hostname.
- Operational: a Worker var changes only with a redirect deploy.

### Options Considered

**Option 1: a verify hostname that serves the domain named in an `x-slingshot-host` header (chosen).**

- Summary: the redirect Worker's optional `CLOUDFLARE_WORKER_REDIRECT_VERIFY_HOSTNAME` is attached as its own Custom Domain. A request to it is served as the domain in the header.
- Pros: works before DNS moves; one fixed hostname for every domain; no change to how real domains resolve.
- Cons: a deployed seam that must be switched off after the last cutover.

**Option 2: send the request to the Worker with a `Host` override.**

- Summary: connect to a Cloudflare address with `Host: <domain>`.
- Pros: no Worker change.
- Cons: cannot work. The domain's DNS points at short.io, Cloudflare routes by `Host` to the zone that owns it, and the Worker has no `workers.dev` URL.

**Option 3: cut over first and verify afterwards.**

- Summary: attach, then compare.
- Pros: no seam.
- Cons: a mismatch is found after visitors have hit it.

## Decision

| Item | Description |
| --- | --- |
| Chosen Solution | Option 1 |
| Rationale | It is the only option that reaches the Worker as the target domain before DNS moves, and it leaves real requests, keys and events alone |
| Rejected Alternatives | Option 2 (impossible, the routing is by `Host`); Option 3 (finds problems after visitors do) |
| Key Assumptions | A redirect deploy leaves a Custom Domain attached through the API alone (ADR 0011), checked at the first cutover. Links are public, so the seam adds no exposure |
| Implementation Outline | `packages/redirect/src/verify-host.ts`, `packages/core/src/verify.ts` (`VERIFY_HOST_HEADER`), `packages/cli/src/commands/verify.ts`, `packages/cli/src/commands/domain-attach.ts` |
| Approval | 2026-12-13 |

The rules:

- **Target-keyed lookups, no events.** A request on the verify hostname with a valid `x-slingshot-host` is served as that domain. A missing or invalid header, or one naming the verify hostname, is a plain `404`. Every lookup (KV key, Cache API not-found key, D1 query, preview `shortUrl`) uses the target domain, the same keys a real request for it uses, so verification reads and writes nothing a real request would not. It records no Analytics Engine event.
- **`no-store`.** Every verifying answer is `Cache-Control: no-store` with `Vary: x-slingshot-host`, the QR code included, so no cache can keep one domain's answer under the verify URL.
- **Recorded expectations.** `verify --via <verify host>` probes short.io on the domain and Slingshot through the verify hostname, and records short.io's answers in `verify-expected.json` (the previous recording is kept as `verify-expected.previous.json`). `verify --live` after cutover compares the live domain with that record, because short.io is no longer reachable on the hostname. `--via` refuses once a live report exists, since a new recording would hold Slingshot's own answers. The last `--via` runs after the last `import-links`.
- **Every short.io slug** (root and catch-all links are compared on their answers, see [Amendments](#amendments)). `--via` also lists the domain's links on short.io (read-only, so it needs `SHORT_IO_API_KEY`) and checks the union of those slugs and the imported ones. A short.io slug without an imported Slingshot link (skipped, failed, created on short.io after the import, or held by a link created in Slingshot) is a mismatch even when both answers agree, because its destination is not the imported one. A short.io link that cannot be parsed or has no slug is reported and exits `1`. The recording holds the whole union, so `--live` checks it too.
- **Strict compare** (relaxed for query order and tracking pages, see [Amendments](#amendments)). `GET` without following redirects, for every slug checked. Status and the raw `Location` (or its absence) must match exactly. A mismatch that differs only in query order or percent-encoding carries a hint and still counts. Any mismatch or request error exits `1`. `--live` probes reach the redirect Worker and are recorded as bot (`other`) events.
- **`domain attach` saves and restores.** `domain attach <host> --replace-records` first writes the address records it will delete to `dns-records-before-attach-<timestamp>.json` and prints the path. If the delete or the attach fails, it recreates the records at once and exits `1`, so a failed cutover leaves the hostname on short.io, not on nothing. A rate limit during the attach restores the records and exits `3`. A host already attached to the redirect Worker is a no-op; one attached to another Worker exits `1`.
- **Detach and rollback are dashboard steps.** The CLI has no detach. Rollback deletes the Custom Domain in the dashboard and restores the records from the snapshots.
- **Lifecycle.** The operator sets the secret and runs a redirect deploy before the first `--via`, and after the last cutover deletes the secret, deploys again and deletes the verify hostname's Custom Domain. The verify hostname must never be a live shortlink domain.

## Consequences

Positive Impacts:

- Every short.io slug and every imported slug is compared before any visitor is moved.
- A failed attach leaves the domain serving from short.io.
- The live re-check needs no access to short.io.

Trade-Offs:

- A seam exists in the deployed Worker while the secret is set.
- Verification takes one probe pair per slug, paced at 100 ms by default.
- `--live` probes appear as bot events.

Risks & Mitigations:

- The verify hostname is a live shortlink domain, whose visitors would get `404` → the runbook forbids it and the Worker answers `404` without a header.
- The secret is left set after the last cutover → the runbook ends with deleting it and deploying.
- A deploy detaches an API-attached Custom Domain → checked after the first cutover with a redirect deploy, `domain attach` printing `already attached` and a clean `verify --live`.

Follow-Up Actions:

- Run the post-deploy check at the first cutover (ADR 0011's assumption).

## Amendments

- 2026-12-14, issue [#8](https://github.com/andrewconnell/slingshot/issues/8): an already-attached host runs the attach follow-ups, which create any missing DNS-AID records; the attach itself is still a no-op. A rollback also deletes the domain's three `_agents` records, so the `_catalog` record does not advertise a `404` from short.io. See ADR [0024](0024-dns-aid-records-are-written-by-domain-attach-after-their-documents-answer-200.md). The decision is unchanged.
- 2026-12-26, issue [#42](https://github.com/andrewconnell/slingshot/issues/42): the strict compare accepts two differences, each reported separately.
  - **Tracking pages.** A short.io domain with a tracking integration answers `200` with a `<meta http-equiv="refresh">` page. `--via` records its URL with `metaRefresh: true`, and a `301`, `302`, `307` or `308` to the same URL matches. short.io's own redirect status stays unchecked for those links.
  - **Query order.** Parameters with different keys may differ in order. The cause is the redirect Worker's `mergeQuery`, which appends a link's UTMs in a fixed order; the import sends `originalURL` unchanged. Merging in place was rejected, because it changes the live redirect path for every link to fix a difference most destinations ignore. Percent-encoding differences still fail.
  - **Unusable answers.** A `429` is retried, and 3 limited slugs in a row stop the run with exit `3`. When more than half of short.io's answers are errors, `--via` does not replace the recording.
- 2026-12-27, issue [#61](https://github.com/andrewconnell/slingshot/issues/61): `--via` compares short.io's root link (slug `""`) and catch-all link (slug `*`) on their real answers instead of reporting them as `no imported Slingshot link`, because the domain's `rootDestination` and `fallback` serve them. A missing or different setting is still a mismatch. Slingshot answers both with `302`, so any other short.io redirect status is a mismatch too.

## References

- Issue: [#5](https://github.com/andrewconnell/slingshot/issues/5)
- PR: [#21](https://github.com/andrewconnell/slingshot/pull/21)
- Code: `packages/redirect/src/verify-host.ts`, `packages/cli/src/commands/verify.ts`, `packages/cli/src/commands/domain-attach.ts`
- Related ADRs: [0011](0011-shortlink-hostnames-are-custom-domains-outside-wrangler-config.md), [0016](0016-short-io-migration-runs-through-an-archived-idempotent-cli.md)
