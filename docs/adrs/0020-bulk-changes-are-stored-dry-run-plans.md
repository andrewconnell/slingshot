---
number: "0020"
title: Bulk changes are stored dry-run plans confirmed by id and digest
status: Accepted
approval_date: 2026-12-13
---

# Bulk changes are stored dry-run plans confirmed by id and digest

## Context

### Problem

Agents change many links at once: tag every link on a domain, move a set of links to another domain, set an expiry. The design requires every bulk operation to be a diff the user confirms, and the confirm must apply exactly the diff that was shown, computed from the same data. Between the dry run and the confirm, another writer can edit or delete a matched link, and the agent can send anything it likes as the confirm.

### Current State

- Every link write goes through `updateLink`, one D1 batch with a `change_log` row and an `updated_at` guard, then a KV write-through and a delayed reconcile (ADR [0014](0014-admin-writes-go-through-services-with-kv-write-through-and-reconcile.md)).
- `change_log.batch_id` exists, with an index, and was always `NULL`.
- The MCP server is stateless: no session holds a plan between two tool calls (ADR [0019](0019-the-mcp-server-is-a-stateless-agents-sdk-handler.md)).
- A Workers Paid invocation allows 1,000 D1 queries (a `batch()` counts as one) and 1,000 KV operations.

### Goals

1. A confirm applies exactly the dry run's changes, or refuses the rows whose links changed since.
1. A plan is confirmed at most once, and only soon after its dry run.
1. A confirm is two short values an agent can pass back without error.
1. Every applied row is traceable to its plan.
1. The REST API, MCP, and later CSV apply (issue [#7](https://github.com/andrewconnell/slingshot/issues/7)) share one path.

### Constraints & Considerations

- No new secret or binding (ADR 0019's goal 3).
- D1 has no interactive transaction, so a confirm of many rows cannot be one atomic unit.
- A confirm runs in one invocation, so its size is bounded by the per-invocation D1 and KV limits.

### Options Considered

**Option 1: the client echoes a digest of ids and `updated_at` back.**

- Summary: the dry run returns the changes and a digest; the confirm resends the filter, operation and digest, and the server recomputes and compares.
- Pros: no stored state.
- Cons: the confirm recomputes from live data, so any change in between fails the whole confirm instead of one row; the agent must resend the whole request exactly; the server must re-run the filter.

**Option 2: a signed token carrying the plan.**

- Summary: the dry run returns the plan signed with an HMAC; the confirm sends it back.
- Pros: no stored state; tamper-evident.
- Cons: a new signing secret (an instance value, deployed and rotated); the token grows with the plan, up to 100 rows, which an agent must copy back exactly; single use needs stored state anyway.

**Option 3: a stored plan, confirmed by id and digest (chosen).**

- Summary: the dry run stores the plan in D1 (`bulk_plan`) and returns its id and a digest; the confirm sends both.
- Pros: two short values; the plan cannot be edited between dry run and confirm; single use is a guarded `UPDATE`; #7's diff app and CSV apply can confirm the same way.
- Cons: a new table (migration `0003`) and stored rows that must be pruned.

## Decision

| Item | Description |
| --- | --- |
| Chosen Solution | Option 3 |
| Rationale | The only option that is single-use, bound to the data shown, and two short values to confirm, with no new secret |
| Rejected Alternatives | Option 1 (one change in between fails the whole confirm; the client resends everything); Option 2 (a new secret, a large token, and single use still needs storage) |
| Key Assumptions | At most 100 links per plan fit one invocation's D1 and KV limits. A user confirms within 15 minutes |
| Implementation Outline | `packages/core/migrations/0003_bulk_plan.sql`; `packages/admin/src/bulk/` (`dryRunBulk`, `applyBulk`); `updateLink` options in `src/links/write.ts`; routes in `src/api/bulk.ts`; tools in `src/mcp/tools/bulk.ts` |
| Approval | 2026-12-13 |

The rules:

- **Operations and filter.** `addTag`, `removeTag`, `moveDomain` and `setExpiry` (an ISO date or `null`), applied to every link the search filter (without paging) matches. At least one filter key is required (`400 filter_required`), so "every link" is never one call. A `moveDomain` to a domain not in the account is `400 unknown_domain`.
- **At most 100 links** (`BULK_MAX_LINKS`). More matches → `400 too_many_links` before anything is stored. Why: each row costs at most 6 D1 queries (the link read, the target domain and slug checks on a move, the write batch, and the reconcile's two reads) and at most 8 KV operations (put and delete, each retried once, plus the reconcile's two keys), so 100 rows stay under 1,000 of each with room for the plan reads. Reconciles run in `waitUntil` after a 10 s delay.
- **The dry run writes no link.** It reads the matching links once, newest first, and decides per link: unchanged, an error (`too_many_tags`, `slug_taken` when the target or an earlier row of the same plan already has the slug, `destination_loops`, `invalid_schedule`), or a change with its exact `updateLink` input. Errors never enter the plan, so a confirm cannot half-move a pair of links with the same slug.
- **The stored plan.** `bulk_plan.items_json` holds `[{ id, updatedAt, shortUrl, input }]` for the changes only. `digest` is the lowercase hex SHA-256 of the UTF-8 `JSON.stringify({ v: 1, accountId, operation, items })`. `expires_at` is 15 minutes after the dry run (`BULK_PLAN_TTL_MS`). A filter that matches nothing stores an empty plan, and confirming it applies nothing.
- **Pruning.** Each dry run that stores a plan first deletes the account's plans whose 15 minutes have passed, confirmed or not. A refused dry run (`filter_required`, `too_many_links`, `unknown_domain`) stores nothing and prunes nothing. Confirming such a plan then answers `404 not_found`, not `409 plan_expired` or `409 plan_applied`.
- **The confirm.** Order: unknown plan → `404 not_found`; digest differs → `400 digest_mismatch`; then one guarded `UPDATE` sets `applied_at` only if it is unset and the plan has not expired. If it changes no row, a re-read answers `409 plan_applied` or `409 plan_expired`. Two confirms can never both apply.
- **Per-row apply.** Each item runs `updateLink(ctx, id, input, { expectUpdatedAt: updatedAt, batchId: planId })` in plan order. `expectUpdatedAt` different from the row it reads is the existing `409 conflict`, and the same `updated_at` guards every statement of the batch, so a change landing at any point after the dry run is refused. A refused row is reported as `changed` (edited since), `gone` (deleted since), or the write's own code; the others apply. `batchId` is written to `change_log.batch_id`.
- **Result rows.** `applied` and `refused` carry the dry run's `shortUrl`, so after a `moveDomain` it is the old URL; the link id identifies the link.
- **A fault mid-confirm.** A failure that is not a refusal answers `500`. Rows already applied stay applied and the plan stays claimed; find them with `change_log.batch_id = <planId>` and run a new dry run for the rest.

## Consequences

Positive Impacts:

- An agent confirms with two short values, and the confirm applies exactly the plan it showed.
- A link changed by another writer is refused alone, never overwritten.
- Every applied change has a `change_log` row with the plan id, through the one write path of ADR 0014.
- #7's CSV apply can store its diff as a plan (`operation_json` holds any operation kind) and reuse the per-row loop.

Trade-Offs:

- A confirm is not atomic: rows apply one batch each, so a fault partway leaves the earlier rows applied.
- One more table, with rows that live until a later dry run prunes them.
- Bulk changes over more than 100 links take several plans.

Risks & Mitigations:

- A plan is confirmed after the user saw a different one → the digest binds the confirm to the plan's account, operation and items.
- A confirm fails partway → `batch_id` finds the applied rows, and a new dry run sees their new values.
- The per-row cost grows → recompute `BULK_MAX_LINKS` against the per-invocation limits when `updateLink` changes.

Follow-Up Actions:

- Issue [#7](https://github.com/andrewconnell/slingshot/issues/7) reuses `bulk_plan` and `applyBulk`'s loop for CSV apply.

## References

- Issue: [#6](https://github.com/andrewconnell/slingshot/issues/6)
- PR: [#23](https://github.com/andrewconnell/slingshot/pull/23)
- Design: `docs/superpowers/specs/issue-1066-20261212-slingshot-shortlinks-design.md` (section "Bulk edit by CSV")
- Code: `packages/admin/src/bulk/service.ts`, `packages/admin/src/bulk/schemas.ts`, `packages/core/migrations/0003_bulk_plan.sql`
- Related ADRs: [0014](0014-admin-writes-go-through-services-with-kv-write-through-and-reconcile.md), [0019](0019-the-mcp-server-is-a-stateless-agents-sdk-handler.md)
