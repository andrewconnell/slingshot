---
number: "0028"
title: The CLI signs in as an OAuth client and stores its session in a private file
status: Accepted
approval_date: 2026-12-26
---

# The CLI signs in as an OAuth client and stores its session in a private file

## Context

### Problem

Most CLI commands need a credential for the Slingshot API. On a new instance the only ready-made way to get the first API token is the MCP tool `create_token`, which puts the plaintext token in the conversation. An agent-run setup must never do that. The CLI needs a way for a person to sign in, and a place to keep what it gets back.

### Current State

- The admin Worker is an OAuth server with dynamic client registration, PKCE and an allow-list (ADR [0013](0013-admin-sign-in-is-an-oauth-server-with-an-allow-list.md)). Access tokens last one hour, refresh tokens 30 days, and client registrations 90 days.
- API tokens (`slt_...`) are not gated by the allow-list and stay valid until revoked.
- The CLI has no runtime dependencies (ADR [0018](0018-cli-ships-as-an-esbuild-bundle-published-by-oidc-on-release.md)) and read its token only from `SLINGSHOT_API_TOKEN`.

### Goals

1. A person signs in through the browser, and no token is copied by hand.
1. Access ends when the person leaves the allow-list.
1. Scripts and CI keep using `SLINGSHOT_API_TOKEN` unchanged.

### Constraints & Considerations

- Security: no token, code or verifier is printed, logged, put in an error or passed as an argument. Stored credentials are readable only by the current user.
- Technology: Node.js built-ins only, on macOS, Windows and Linux.
- Operational: the admin Worker's code does not change.

### Options Considered

**Option 1: keep the OAuth session in a private file (chosen).**

- Summary: the CLI registers as a public client, signs in with PKCE and a loopback redirect, and stores the access and refresh tokens in `credentials.json`.
- Pros: the allow-list applies to every request and refresh; a session ends after 30 days; `logout` revokes it; works the same on every system with no dependency.
- Cons: refresh code in the CLI; the tokens are plaintext on disk, protected by file permissions only.

**Option 2: sign in, then create an API token and store that.**

- Summary: use the OAuth session once to call `POST /api/tokens`, and keep the `slt_` token.
- Pros: no refresh code.
- Cons: the token outlives the person's place on the allow-list and never expires, so it is one more long-lived secret to find and revoke.

**Option 3: keep the OAuth session in the system keychain.**

- Summary: Option 1, stored in macOS Keychain, Windows Credential Manager or the Linux Secret Service.
- Pros: encrypted at rest, with access control from the system.
- Cons: Node.js has no built-in keychain API, so it needs a native dependency or a different command-line tool per system; a headless Linux machine often has no Secret Service.

## Decision

| Item | Description |
| --- | --- |
| Chosen Solution | Option 1 |
| Rationale | Access follows the allow-list and ends on its own, with no Worker change and no dependency |
| Rejected Alternatives | Option 2 (a long-lived secret the allow-list does not control); Option 3 (breaks the no-dependency rule and is not available everywhere) |
| Key Assumptions | The browser runs on the same computer as the CLI. The Worker accepts any port on a registered loopback redirect, and accepts the previous refresh token until the new one is used |
| Implementation Outline | `packages/cli/src/slingshot/` (`oauth.ts`, `callback.ts`, `credentials.ts`, `session.ts`, `client.ts`), `packages/cli/src/commands/login.ts`, `packages/cli/src/browser.ts` |
| Approval | 2026-12-26 |

The rules:

- **Precedence.** `SLINGSHOT_API_TOKEN` wins when set, and no stored session is then read or refreshed. Only `login` opens a browser.
- **Sign-in.** Each `login` registers a new client with the redirect `http://127.0.0.1/callback`, then listens on a free port on `127.0.0.1` for up to five minutes. A callback counts only with the right `state` and `iss`. OAuth requests never follow a redirect.
- **Storage.** `credentials.json` holds one session per admin origin, in `$XDG_CONFIG_HOME/slingshot` (absolute paths only), `%APPDATA%\slingshot` on Windows, or `~/.config/slingshot`. The file is `0600` in a `0700` directory and is replaced whole. On Windows it has the permissions of its directory.
- **Refresh.** An access token with 60 seconds or less left is refreshed before use. A request refused with `401` is sent again once with a renewed token, `POST` included, because the Worker did not process it. Only `invalid_grant` and `invalid_client` end a session.
- **Sign-out.** `logout` deletes the local session first, then revokes it at the Worker.

## Consequences

Positive Impacts:

- The first credential on a new instance never passes through a conversation.
- Removing a person from the allow-list ends their CLI access too.
- `logout` and the 30-day limit leave no forgotten long-lived token.

Trade-Offs:

- A person signs in again at least every 30 days.
- The browser must run where the CLI runs, so SSH sessions use an API token.
- Any program running as the same user can read the file.

Risks & Mitigations:

- A refused identity never reaches the CLI, because the Worker shows its refusal in the browser → the CLI stops after five minutes and names the allow-list setting.
- Another local program calls the listener → a wrong `state` or `iss` gets a `400`, and the wait goes on.
- Two commands refresh at the same moment → the one refused uses the session the other stored. If both succeed and are stored out of order, the next refresh asks for a new sign-in. This is accepted, with no lock.
- A `login` or `logout` finishes during another command's refresh → the refresh does not overwrite the new session or restore the deleted one.
- A Worker or library change breaks what the CLI relies on → `packages/admin/test/sign-in.test.ts` pins the unregistered loopback port and refresh token revocation.

Follow-Up Actions:

- After the release, run `slingshot login`, `whoami` and `logout` once against a real instance: the first test with a real browser and provider.

## References

- Issue: [#39](https://github.com/andrewconnell/slingshot/issues/39)
- PR: [#43](https://github.com/andrewconnell/slingshot/pull/43)
- Docs: [`packages/cli/README.md`](../../packages/cli/README.md#sign-in)
- Related ADRs: [0013](0013-admin-sign-in-is-an-oauth-server-with-an-allow-list.md), [0018](0018-cli-ships-as-an-esbuild-bundle-published-by-oidc-on-release.md)
