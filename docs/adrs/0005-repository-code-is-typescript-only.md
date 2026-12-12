---
number: "0005"
title: Repository code is TypeScript only
status: Accepted
approval_date: 2026-12-12
---

# Repository code is TypeScript only

## Context

### Problem

A repo that mixes TypeScript and JavaScript holds two standards, and untyped JavaScript tooling is the code least likely to be reviewed. Nothing stops a new `.js` file from landing unless something checks.

### Current State

- Workers and packages are TypeScript. Repo tooling (`scripts/`) is the open question.
- Node 22.18 and later (and 24.2 and later) strip TypeScript types unflagged, so tooling can run without a build step.
- The root `package.json` pins `"engines": { "node": ">=22.18.0 <23 || >=24.2.0" }`.

### Goals

1. Every maintained file is type-checked.
1. New JavaScript cannot land unnoticed.
1. Tooling runs with no build step in front of it.

### Constraints & Considerations

- Type stripping cannot run syntax with runtime semantics (`enum`, `namespace`, parameter properties) and does not work inside `node_modules`.
- A compile step in front of tooling would complicate every CI job and hook that calls it.

### Options Considered

**Option 1: `.mts` through Node type stripping.**

- Summary: tooling is `.mts`, run as `node scripts/foo.mts`, type-checked with a `noEmit` config.
- Pros: no build step; each file's module system is explicit.
- Cons: erasable syntax only; import specifiers carry `.mts`.

**Option 2: `.ts` through Node type stripping.**

- Pros: conventional extension.
- Cons: with no root `"type"` field, Node guesses the module system per file.

**Option 3: compile tooling to JavaScript.**

- Pros: any syntax.
- Cons: adds a build step in front of every script and hook.

**Enforcement options:** a rule file only (convention, nothing stops a file); a Claude Code hook (catches only Claude Code sessions); a CI guard (catches every route).

## Decision

| Item | Description |
| --- | --- |
| Chosen Solution | Option 1, enforced by a CI guard |
| Rationale | No build step in front of tooling, and the guard sees every change because the scripts workflow has no path filter |
| Rejected Alternatives | Option 2 (module-system guessing); Option 3 (build step); rule-only and hook-only enforcement |
| Key Assumptions | Node 22.18 or later everywhere tooling runs |
| Implementation Outline | `tsconfig.scripts.json`, `scripts/typescript-only.mts` and its test, `npm run typecheck:scripts` in CI, `.claude/rules/TYPESCRIPT.md` |
| Approval | 2026-12-12 |

The rules:

- **Guard:** `scripts/typescript-only.mts` fails on any tracked `.js`, `.mjs`, `.cjs` or `.jsx` outside its allowlist, and on any allowlist entry that covers no JavaScript. Every entry carries a reason.
- **Tooling** is `.mts`, run as `node scripts/foo.mts`, with the CLI entry guarded by `if (import.meta.main)`.
- **Type-check:** `tsconfig.scripts.json` (`noEmit`, `nodenext`, `strict`, `allowImportingTsExtensions`, `erasableSyntaxOnly`, `verbatimModuleSyntax`) through `npm run typecheck:scripts`. Workspace packages carry their own `tsconfig.json` and run `npm run typecheck`.
- **Typing policy:** `strict`; external data typed `unknown` or a declared interface and narrowed; `any` only with an inline `// reason:` comment.

## Consequences

Positive Impacts:

- One standard: every maintained file is type-checked.
- New JavaScript fails CI on the PR that adds it.

Trade-Offs:

- `.mts` import specifiers and erasable-only syntax differ from conventional TypeScript style.

Risks & Mitigations:

- Non-erasable syntax fails at run time → `erasableSyntaxOnly` rejects it at type-check time.
- A stale allowlist entry hides future JavaScript → the guard fails on an entry that covers nothing.

Follow-Up Actions:

- None.

## References

- Rule: `.claude/rules/TYPESCRIPT.md`
