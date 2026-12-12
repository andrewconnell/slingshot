# Architecture Decision Records (ADRs)

Architecturally-significant decisions for this repo are recorded as ADRs in `docs/adrs/`. See `docs/adrs/README.md` for the index and `docs/adrs/0000-adr-template.md` for the template.

## Proactively check for ADRs

At the end of **executing a plan** (`superpowers:executing-plans` / `superpowers:subagent-driven-development`) or a **substantial set of coding decisions**, review the session and ask: *did we make any architecturally-significant decisions that aren't captured in `docs/adrs/`?*

A decision is **ADR-worthy** when it:

- chose between real alternatives with lasting trade-offs (not an obvious or trivial implementation detail),
- affects architecture, data flow, cross-cutting conventions, the build/deploy pipeline, an external integration, or security posture,
- would be costly to reverse, or
- is one whose rationale future-me would want to recover.

If yes, surface the candidates, confirm which warrant an ADR, then write them. **Do not** create ADRs for routine bug fixes, styling tweaks, copy/content edits, or dependency bumps — and don't over-generate; a handful of substantive records beats noise.

Also update an **existing** ADR (rather than adding a new one) when a later decision changes or refines it; when one decision fully replaces another, set the old ADR's Status to `Superseded` and cross-link both.

## Conventions

- **Location:** `docs/adrs/`. Keep the index at `docs/adrs/README.md` current.
- **Filenames:** `####-description.md` — zero-padded number, all lowercase, dashes between words (e.g. `0006-rss-feed-generation-strategy.md`). Next number = highest existing + 1.
- Start from `0000-adr-template.md`. Status is one of Proposed / Accepted / Deprecated / Superseded.
- Keep records concise and factual; prefer bullets over prose.

## Process

At the end of qualifying work: (1) list the candidate decisions, (2) confirm with me which warrant an ADR, (3) write/update the ADR file(s), (4) update `docs/adrs/README.md`, (5) commit.
