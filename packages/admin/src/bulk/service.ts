import { findAccountDomain } from '../domains/service';
import { sha256Hex } from '../encoding';
import { MAX_TAGS, unknownDomain } from '../links/defaults';
import { duplicateRefusal } from '../links/duplicates';
import {
  LINK_COLUMNS,
  LINK_FROM,
  linkFilterSql,
  rowFromD1,
  toLink,
  type AdminLinkRow,
} from '../links/read';
import type { LinkFilterInput } from '../links/schemas';
import { checkNoLoop, checkSchedule, createLink, slugTaken, updateLink } from '../links/write';
import type { ServiceContext } from '../service/context';
import { toD1Time } from '../service/d1-errors';
import { ApiFailure } from '../service/errors';
import {
  BULK_MAX_LINKS,
  BULK_PLAN_TTL_MS,
  type BulkDryRunInput,
  type BulkPlan,
  type BulkResult,
  type PlanItem,
  type PlanOperation,
  type UpdatePlanItem,
} from './schemas';

// Binds a plan to its data: lowercase hex SHA-256 of the UTF-8
// JSON.stringify({ v: 1, accountId, operation, items }). A confirm
// names the plan and its digest, so it confirms exactly what the dry
// run showed. A filter plan's items have no row or create key, so its
// digest is the same as before CSV plans existed.
export async function planDigest(
  accountId: string,
  operation: PlanOperation,
  items: PlanItem[],
): Promise<string> {
  return sha256Hex(JSON.stringify({ v: 1, accountId, operation, items }));
}

type Change = BulkPlan['changes'][number];
type PlanError = BulkPlan['errors'][number];

// What a dry run decides for one link.
type Outcome =
  | { kind: 'unchanged' }
  | { kind: 'error'; code: string; message: string }
  | {
      kind: 'change';
      field: Change['field'];
      before: Change['before'];
      after: Change['after'];
      input: UpdatePlanItem['input'];
    };

const UNCHANGED: Outcome = { kind: 'unchanged' };

function errorOf(failure: ApiFailure): Outcome {
  return { kind: 'error', code: failure.code, message: failure.message };
}

// The refusal a link write rule throws, or null when it passes. Only
// an ApiFailure is a refusal; anything else is a fault and propagates.
export function refusalOf(check: () => void): ApiFailure | null {
  try {
    check();
    return null;
  } catch (err) {
    if (err instanceof ApiFailure) {
      return err;
    }
    throw err;
  }
}

// Tags are compared exactly (case-sensitive), as the link stores them.
function addTag(row: AdminLinkRow, shortUrl: string, tag: string): Outcome {
  if (row.tags.includes(tag)) {
    return UNCHANGED;
  }
  if (row.tags.length >= MAX_TAGS) {
    return {
      kind: 'error',
      code: 'too_many_tags',
      message: `${shortUrl} already has ${MAX_TAGS} tags.`,
    };
  }
  const tags = [...row.tags, tag];
  return {
    kind: 'change',
    field: 'tags',
    before: [...row.tags].sort(),
    after: [...tags].sort(),
    input: { tags },
  };
}

function removeTag(row: AdminLinkRow, tag: string): Outcome {
  if (!row.tags.includes(tag)) {
    return UNCHANGED;
  }
  const tags = row.tags.filter((t) => t !== tag);
  return {
    kind: 'change',
    field: 'tags',
    before: [...row.tags].sort(),
    after: [...tags].sort(),
    input: { tags },
  };
}

// A move keeps the slug, so it is refused when the target already has
// it, or when an earlier change of this plan moves a link with the same
// slug there (claimed): a pair can never be half-moved by the confirm.
async function moveDomain(
  ctx: ServiceContext,
  row: AdminLinkRow,
  target: { id: string; hostname: string },
  claimed: Set<string>,
): Promise<Outcome> {
  if (row.domain_id === target.id) {
    return UNCHANGED;
  }
  if (claimed.has(row.slug) || (await slugTaken(ctx, target.id, row.slug))) {
    return {
      kind: 'error',
      code: 'slug_taken',
      message: `${row.slug} is already a link on ${target.hostname}.`,
    };
  }
  const loop = refusalOf(() => {
    checkNoLoop(row.destination, target.hostname, row.slug, 'destination');
    if (row.expired_destination !== null) {
      checkNoLoop(row.expired_destination, target.hostname, row.slug, 'expiredDestination');
    }
  });
  if (loop !== null) {
    return errorOf(loop);
  }
  claimed.add(row.slug);
  return {
    kind: 'change',
    field: 'domain',
    before: row.hostname,
    after: target.hostname,
    input: { domain: target.hostname },
  };
}

function setExpiry(row: AdminLinkRow, expiresAt: string | null): Outcome {
  if (row.expires_at === expiresAt) {
    return UNCHANGED;
  }
  const invalid = refusalOf(() => checkSchedule({ ...row, expires_at: expiresAt }));
  if (invalid !== null) {
    return errorOf(invalid);
  }
  return {
    kind: 'change',
    field: 'expiresAt',
    before: row.expires_at,
    after: expiresAt,
    input: { expiresAt },
  };
}

// The dry run of a bulk operation: reads the links the filter matches
// (newest first, at most BULK_MAX_LINKS), decides per link whether it
// is unchanged, refused or changed, and stores the plan in bulk_plan
// with the updated_at of every row it will change. Nothing in link is
// written. An empty filter, an unknown target domain and too many
// matches are refused before anything is stored.
export async function dryRunBulk(ctx: ServiceContext, body: BulkDryRunInput): Promise<BulkPlan> {
  const { filter, operation } = body;
  if (Object.values(filter).every((value) => value === undefined)) {
    throw new ApiFailure(
      400,
      'filter_required',
      'Name at least one filter. To change every link on a domain, filter by domain.',
    );
  }
  let target: { id: string; hostname: string } | null = null;
  if (operation.kind === 'moveDomain') {
    const found = await findAccountDomain(ctx, operation.domain);
    if (found === null) {
      throw unknownDomain();
    }
    target = { id: found.id, hostname: found.hostname };
  }

  let rows: AdminLinkRow[] = [];
  const sql = linkFilterSql(ctx, filter);
  if (sql !== null) {
    const { results } = await ctx.env.DB.prepare(
      `SELECT ${LINK_COLUMNS} ${LINK_FROM} WHERE ${sql.where.map((w) => `(${w})`).join(' AND ')}
       ORDER BY l.created_at DESC, l.id DESC LIMIT ?`,
    )
      .bind(...sql.values, BULK_MAX_LINKS + 1)
      .all();
    rows = results.map(rowFromD1);
  }
  if (rows.length > BULK_MAX_LINKS) {
    throw new ApiFailure(
      400,
      'too_many_links',
      `More than ${BULK_MAX_LINKS} links match. Narrow the filter.`,
    );
  }

  const items: UpdatePlanItem[] = [];
  const changes: Change[] = [];
  const errors: PlanError[] = [];
  const claimed = new Set<string>();
  let unchanged = 0;
  for (const row of rows) {
    const { shortUrl } = toLink(row);
    let outcome: Outcome;
    if (operation.kind === 'addTag') {
      outcome = addTag(row, shortUrl, operation.tag);
    } else if (operation.kind === 'removeTag') {
      outcome = removeTag(row, operation.tag);
    } else if (operation.kind === 'moveDomain') {
      // target is set above for every moveDomain
      outcome = await moveDomain(ctx, row, target!, claimed);
    } else {
      outcome = setExpiry(row, operation.expiresAt);
    }
    if (outcome.kind === 'unchanged') {
      unchanged++;
    } else if (outcome.kind === 'error') {
      errors.push({ linkId: row.id, shortUrl, code: outcome.code, message: outcome.message });
    } else {
      const { field, before, after, input } = outcome;
      changes.push({ linkId: row.id, shortUrl, field, before, after });
      items.push({ id: row.id, updatedAt: row.updated_at, shortUrl, input });
    }
  }

  const { planId, digest, expiresAt } = await storePlan(ctx, operation, filter, items);
  return {
    planId,
    digest,
    expiresAt,
    operation,
    filter,
    matched: rows.length,
    unchanged,
    changes,
    errors,
  };
}

// Stores a plan for a later confirm, valid for BULK_PLAN_TTL_MS, and
// prunes the account's expired plans in the same batch. items_json is
// the items as given (JSON.stringify drops an undefined key), and the
// digest binds them.
export async function storePlan(
  ctx: ServiceContext,
  operation: PlanOperation,
  filter: LinkFilterInput | Record<string, never>,
  items: PlanItem[],
): Promise<{ planId: string; digest: string; expiresAt: string }> {
  const planId = crypto.randomUUID();
  const digest = await planDigest(ctx.accountId, operation, items);
  const now = toD1Time(ctx.now);
  const expiresAt = toD1Time(new Date(ctx.now.getTime() + BULK_PLAN_TTL_MS));
  const db = ctx.env.DB;
  await db.batch([
    db
      .prepare('DELETE FROM bulk_plan WHERE account_id = ? AND expires_at <= ?')
      .bind(ctx.accountId, now),
    db
      .prepare(
        `INSERT INTO bulk_plan (id, account_id, operation_json, filter_json, items_json,
           digest, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        planId,
        ctx.accountId,
        JSON.stringify(operation),
        JSON.stringify(filter),
        JSON.stringify(items),
        digest,
        now,
        expiresAt,
      ),
  ]);
  return { planId, digest, expiresAt };
}

// The bulk_plan columns a confirm reads.
interface StoredPlan {
  digest: string;
  items_json: string;
}

// Why a row of a confirmed plan was not applied: the codes of the
// link's own write refusals, except that a link changed or deleted
// since the dry run says so in the plan's terms.
function refusalOfRow(failure: ApiFailure): { code: string; message: string } {
  if (failure.code === 'conflict') {
    return { code: 'changed', message: 'The link changed after the dry run.' };
  }
  if (failure.code === 'not_found') {
    return { code: 'gone', message: 'The link was deleted after the dry run.' };
  }
  return { code: failure.code, message: failure.message };
}

// Confirms a stored plan by its id and digest: claims it once (a guarded
// UPDATE of applied_at, so two confirms cannot both apply, and an
// expired plan is never claimed), then applies each item in plan order,
// logged under the plan id: a change through updateLink, guarded by the
// updated_at the dry run saw, and a new link through createLink. A
// change whose link changed or was deleted since is refused and left as
// it is, and a new link a write rule refuses (such as a slug taken
// since) is refused with that rule's code; the rest apply. A new link
// without a slug is checked for a duplicate again, because an earlier
// confirm that was cut off may still have been running during this
// plan's dry run. A fault other than a refusal propagates: the rows
// before it stay applied and the plan stays claimed.
export async function applyBulk(
  ctx: ServiceContext,
  planId: string,
  digest: string,
): Promise<BulkResult> {
  const db = ctx.env.DB;
  const plan = await db
    .prepare('SELECT digest, items_json FROM bulk_plan WHERE id = ? AND account_id = ?')
    .bind(planId, ctx.accountId)
    .first<StoredPlan>();
  if (plan === null) {
    throw new ApiFailure(404, 'not_found', 'No such bulk plan.');
  }
  if (plan.digest !== digest) {
    throw new ApiFailure(
      400,
      'digest_mismatch',
      'The digest does not match this plan. Use the digest the dry run returned.',
    );
  }
  // .run(), not batch(): the claim is one statement, and the items'
  // writes are the confirm's only batches
  const now = toD1Time(ctx.now);
  const claim = await db
    .prepare(
      `UPDATE bulk_plan SET applied_at = ?
       WHERE id = ? AND account_id = ? AND applied_at IS NULL AND expires_at > ?`,
    )
    .bind(now, planId, ctx.accountId, now)
    .run();
  if (claim.meta.changes === 0) {
    const state = await db
      .prepare(
        `SELECT EXISTS (SELECT 1 FROM bulk_plan WHERE id = ? AND account_id = ? AND applied_at IS NOT NULL)
           AS applied`,
      )
      .bind(planId, ctx.accountId)
      .first<{ applied: number }>();
    if (state!.applied === 1) {
      throw new ApiFailure(409, 'plan_applied', 'This plan was already confirmed.');
    }
    throw new ApiFailure(409, 'plan_expired', 'This plan expired. Run the dry run again.');
  }

  // written by storePlan from its PlanItem[]
  const items = JSON.parse(plan.items_json) as PlanItem[];
  const result: BulkResult = { planId, applied: [], refused: [] };
  for (const item of items) {
    // a result row has a row key only when its item has one
    const row = item.row === undefined ? {} : { row: item.row };
    try {
      if ('create' in item) {
        const { domain: hostname, slug } = item.input;
        if (slug === undefined && hostname !== undefined) {
          // createLink refuses an unknown domain itself
          const domain = await findAccountDomain(ctx, hostname);
          // links this confirm wrote are not duplicates
          const written = result.applied.map((a) => a.linkId);
          const duplicate =
            domain === null ? null : await duplicateRefusal(ctx, domain, item.input, written);
          if (duplicate !== null) {
            throw duplicate;
          }
        }
        const link = await createLink(
          ctx,
          { ...item.input, source: 'created' },
          { batchId: planId },
        );
        result.applied.push({ linkId: link.id, shortUrl: link.shortUrl, ...row });
      } else {
        await updateLink(ctx, item.id, item.input, {
          expectUpdatedAt: item.updatedAt,
          batchId: planId,
        });
        result.applied.push({ linkId: item.id, shortUrl: item.shortUrl, ...row });
      }
    } catch (err) {
      if (!(err instanceof ApiFailure)) {
        throw err;
      }
      result.refused.push(
        'create' in item
          ? { linkId: null, shortUrl: item.shortUrl, ...row, code: err.code, message: err.message }
          : { linkId: item.id, shortUrl: item.shortUrl, ...row, ...refusalOfRow(err) },
      );
    }
  }
  return result;
}
