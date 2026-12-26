---
number: "0013"
title: "Admin sign-in: one Worker as OAuth server, upstream GitHub and Microsoft, allow-list as a Worker secret, hashed API tokens"
status: Proposed
approval_date:
---

# Admin sign-in: one Worker as OAuth server, upstream GitHub and Microsoft, allow-list as a Worker secret, hashed API tokens

## Context

### Problem

The admin Worker serves a REST API and an MCP server that manage every link. MCP clients need a standard way to sign in, the CLI and scripts need a non-interactive credential, and only the operator may get in. The repo is public, so the list of who may get in must not be committed or leak through deploy logs.

### Current State

- Before this decision the admin Worker answered `501` to every request.
- MCP clients discover an authorization server through `/.well-known` documents and register themselves (DCR, or a CIMD client id).
- The deploy logs of a public repo are public. Wrangler prints each plain-text var truncated to its first 37 characters plus `...`, and GitHub's exact-value masking cannot hide a truncated value.

### Goals

1. An MCP client signs in with no manual setup, and only allow-listed people reach the API.
1. The CLI and scripts use a credential that needs no browser.
1. No identity, token or secret is committed or printed in a public log.

### Constraints & Considerations

- Security: tokens never appear in logs, and a stolen database must not yield usable tokens.
- Technology: Cloudflare only (ADR [0001](0001-cloudflare-only-architecture.md)); the provider library is `@cloudflare/workers-oauth-provider`.
- Operational: one operator today, multiple accounts later.

### Options Considered

**Option 1: one Worker is the OAuth server; GitHub and Microsoft are upstream identity providers; allow-list is a Worker secret; API tokens are hashed (chosen).**

- Summary: one combined `OAuthProvider` serves discovery, DCR, CIMD, the token endpoint and the protected `/api` and `/mcp`. Sign-in delegates to GitHub or Microsoft. An allow-list of identity keys decides who may sign in. API tokens (`slt_`) are stored as SHA-256.
- Pros: standards-based for MCP clients; no password store; one place enforces auth; the allow-list never reaches a log.
- Cons: more code than a shared secret; the operator registers two OAuth apps.

**Option 2: a single shared bearer secret.**

- Summary: one secret in an environment variable, sent by every client.
- Pros: trivial.
- Cons: not a flow MCP clients can run; no per-client revocation; one leak is a full compromise.

**Option 3: Cloudflare Access in front of the Worker.**

- Summary: Zero Trust handles sign-in and the Worker trusts its JWT.
- Pros: no auth code in the Worker.
- Cons: not self-contained for other operators; MCP clients cannot run its interactive flow without extra setup.

## Decision

| Item | Description |
| --- | --- |
| Chosen Solution | Option 1 |
| Rationale | MCP clients speak OAuth; delegating identity to GitHub and Microsoft avoids storing credentials; one `OAuthProvider` keeps auth in one wrapper (`guardApi`) |
| Rejected Alternatives | Option 2 (no per-client revocation, not MCP-compatible); Option 3 (not self-contained, awkward for MCP clients) |
| Key Assumptions | One account in v1 (fixed id), one scope `admin`; the admin origin comes from configuration, never from the request `Host`, and any other scheme or host gets `421` |
| Implementation Outline | Identity keys are `github:<numeric id>` and `microsoft:<tid>/<oid>` from a validated ID token. The allow-list is the Worker secret `CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES`, uploaded with `--secrets-file`, because a `--var` would print its first 37 characters in the public log; an invalid list fails closed. A refused sign-in shows the caller their own key. `guardApi` re-checks the allow-list for OAuth callers and revokes a removed identity's grants; `tokenExchangeCallback` re-checks it on refresh. API tokens are `slt_` plus 32 random bytes, stored as SHA-256, shown once, with no slow hash (a 256-bit token cannot be guessed, and a deterministic hash allows an indexed lookup). They belong to the account, are not gated by the allow-list, and stay valid until revoked |
| Approval | Pending |

## Consequences

Positive Impacts:

- MCP clients register and sign in on their own; the CLI uses a token.
- A removed identity loses its OAuth sessions at its next call or refresh.
- A leaked database yields no usable token.

Trade-Offs:

- API tokens outlive an allow-list removal, including tokens the removed identity created; the operator revokes them with `DELETE /api/tokens/{id}`.
- API tokens carry no scopes in v1.
- The operator registers a GitHub OAuth app, a Microsoft Entra app, or both. A provider is offered only when its client id and client secret are both set.

Risks & Mitigations:

- A misconfigured allow-list locks everyone out → fails closed with a `500` naming the setting (never its value); API tokens keep working, so the operator can still reach the API.
- KV deletes are eventually consistent, so a revoked grant can answer briefly after revocation → accepted for one operator.
- A Microsoft ID token for another tenant or app → issuer, `tid`, audience, expiry and signing key are validated.
- Open registration lets anyone register any redirect URI, so an automatic error redirect would make the admin host an open redirector (RFC 9700 section 4.11.2) → every invalid authorization request gets a local `400` page; the Worker redirects to a client only after the user acts (Deny on the consent page, or `access_denied` from the provider).
- The unauthenticated endpoints (`/oauth/register`, `/authorize`, `/oauth/token`, the sign-in callbacks) write to KV on every call, so a stranger can run up cost or exhaust the Free plan's daily KV writes, which `LINKS` shares → the operator adds a Cloudflare WAF rate limiting rule on the admin hostname (`packages/admin/README.md` > "Deploy your instance"); a Workers rate-limiting binding is a possible follow-up.

Follow-Up Actions:

- Issue #6 mounts the MCP handler at `/mcp`.
- Add per-token scopes and multiple accounts when a second user needs them.

## References

- Issue: #3
- Related ADRs: [0001](0001-cloudflare-only-architecture.md), [0012](0012-no-invocation-logs-on-either-worker.md)
