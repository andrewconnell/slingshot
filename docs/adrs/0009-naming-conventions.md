---
number: "0009"
title: Naming conventions for folders, npm packages, Workers, workflows and slugs
status: Accepted
approval_date: 2026-12-12
---

# Naming conventions for folders, npm packages, Workers, workflows and slugs

## Context

### Problem

A product made of several packages and two Workers needs one naming scheme, so a name in one place predicts the name everywhere else. The bare npm name `slingshot` is likely taken, and scoped names do not fit the tag-prefix rule used by the release tooling (ADR [0002](0002-one-release-unit-for-the-product.md)). Slugs, the product's central data, also need written rules, because the redirect Worker, the admin Worker, the CLI and the importers must all agree on what a valid slug is.

### Current State

- The workspace holds `core`, `redirect`, `admin` and `cli`.
- Deploy workflows arrive with the Worker issues (#2 to #5).

### Goals

1. One name per package, derivable everywhere it appears.
1. One definition of a valid slug, shared through `core`.

### Constraints & Considerations

- Cloudflare Worker names are per account, and workflow filenames appear in the Actions UI and in `gh workflow run`.
- Migrations must be applied by something that owns the database.
- Slugs are case-sensitive and case is never changed or folded: `aconn.me/7YpFM7` and `aconn.me/7ypfm7` are different links.

### Options Considered

**Option 1: one scheme derived from the folder name (chosen).**

- Summary: folder `packages/<name>`, npm `@andrewconnell/slingshot-<name>`, Worker `slingshot-<name>`, deploy workflow `deploy-slingshot-<name>.yml`.
- Pros: any one name derives the others.
- Cons: the `slingshot-` prefix is repeated.

**Option 2: independent names per artifact.**

- Pros: each name can be shortest for its context.
- Cons: a lookup table instead of a rule.

## Decision

| Item | Description |
| --- | --- |
| Chosen Solution | Option 1 |
| Rationale | A name is derived, never looked up |
| Rejected Alternatives | Option 2 |
| Key Assumptions | Package names stay one word after the prefix |
| Implementation Outline | The names below; the slug rules live in `core` and are consumed by both Workers and the CLI |
| Approval | 2026-12-12 |

| Thing | Name | Example |
| --- | --- | --- |
| Folder | `packages/<name>` | `packages/redirect` |
| npm package | `@andrewconnell/slingshot-<name>` | `@andrewconnell/slingshot-redirect` |
| Cloudflare Worker | `slingshot-<name>` | `slingshot-redirect` |
| Deploy workflow | `deploy-slingshot-<name>.yml` | `deploy-slingshot-redirect.yml` |

Only Workers have a deploy workflow. The workflows arrive with the Worker issues.

The rules:

- **Migrations** live in `packages/core/migrations/`. The admin deploy applies them (a later issue). The redirect deploy never touches the schema.
- **Slug characters:** `A-Z a-z 0-9 - _ . ~`, 1 to 128 characters, no leading `.`. Slugs are case-sensitive.
- **Random slugs** are 7 characters from `23456789abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ`, an alphabet that leaves out the confusable `0 1 O I l`.
- **The leading-dot rule** keeps every slug out of the `/.well-known/` space the redirect Worker answers itself.
- **CI setting names** follow `docs/ci-naming-conventions.md`.

## Consequences

Positive Impacts:

- Any name derives every other name for the same package.
- One slug definition in `core` serves both Workers, the CLI and the importers.

Trade-Offs:

- Renaming a package means renaming its folder, npm name, Worker and workflow together.

Risks & Mitigations:

- A Worker name collides with another in the account → the `slingshot-` prefix makes that unlikely.
- The slug alphabet is a one-way door once links exist → the rules are written and tested in `core` before any link is created.

Follow-Up Actions:

- Add each deploy workflow with its Worker issue.

## References

- Design: `docs/superpowers/specs/issue-1066-20261212-slingshot-shortlinks-design.md`
- Related ADRs: [0001](0001-cloudflare-only-architecture.md), [0002](0002-one-release-unit-for-the-product.md)
