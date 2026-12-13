import { findAccountDomain } from '../domains/service';
import { sha256Hex } from '../encoding';
import { MAX_TAGS, unknownDomain } from '../links/defaults';
import {
  LINK_COLUMNS,
  LINK_FROM,
  linkFilterSql,
  rowFromD1,
  toLink,
  type AdminLinkRow,
} from '../links/read';
import { checkNoLoop, checkSchedule, slugTaken } from '../links/write';
import type { ServiceContext } from '../service/context';
import { toD1Time } from '../service/d1-errors';
import { ApiFailure } from '../service/errors';
import {
  BULK_MAX_LINKS,
  BULK_PLAN_TTL_MS,
  type BulkDryRunInput,
  type BulkOperationInput,
  type BulkPlan,
  type PlanItem,
} from './schemas';

// Binds a plan to its data: lowercase hex SHA-256 of the UTF-8
// JSON.stringify({ v: 1, accountId, operation, items }). A confirm
// names the plan and its digest, so it confirms exactly what the dry
// run showed.
export async function planDigest(
  accountId: string,
  operation: BulkOperationInput,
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
      input: PlanItem['input'];
    };

const UNCHANGED: Outcome = { kind: 'unchanged' };

function errorOf(failure: ApiFailure): Outcome {
  return { kind: 'error', code: failure.code, message: failure.message };
}

// The refusal a link write rule throws, or null when it passes. Only
// an ApiFailure is a refusal; anything else is a fault and propagates.
function refusalOf(check: () => void): ApiFailure | null {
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

  const items: PlanItem[] = [];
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
