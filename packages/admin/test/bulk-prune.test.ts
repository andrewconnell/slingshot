import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { pruneExpiredPlans } from '../src/bulk/prune';
import { captureLogs } from './helpers/fetch-mock';
import { newAccount } from './helpers/api';

const NOW = new Date('2026-12-14T02:30:00.000Z');

async function plan(accountId: string, expiresAt: string, applied: boolean): Promise<string> {
  const id = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO bulk_plan (id, account_id, operation_json, filter_json, items_json,
       digest, created_at, expires_at, applied_at)
     VALUES (?, ?, '{}', '{}', '[]', 'd', '2026-12-14T00:00:00.000Z', ?, ?)`,
  )
    .bind(id, accountId, expiresAt, applied ? '2026-12-14T01:00:00.000Z' : null)
    .run();
  return id;
}

async function remaining(ids: string[]): Promise<string[]> {
  const { results } = await env.DB.prepare(
    `SELECT id FROM bulk_plan WHERE id IN (${ids.map(() => '?').join(',')})`,
  )
    .bind(...ids)
    .all<{ id: string }>();
  return results.map((r) => r.id);
}

describe('pruneExpiredPlans', () => {
  it('deletes every account\'s plans expired at or before now, applied or not', async () => {
    const logs = captureLogs();
    const a = (await newAccount()).accountId;
    const b = (await newAccount()).accountId;
    const unappliedA = await plan(a, '2026-12-14T02:29:59.999Z', false);
    const appliedB = await plan(b, '2026-12-14T01:00:00.000Z', true);
    const atNow = await plan(a, '2026-12-14T02:30:00.000Z', false);
    const justAfter = await plan(b, '2026-12-14T02:30:00.001Z', true);
    const unexpired = await plan(a, '2026-12-14T02:40:00.000Z', false);

    const count = await pruneExpiredPlans(env.DB, NOW);

    expect(count).toBeGreaterThanOrEqual(3);
    expect((await remaining([unappliedA, appliedB, atNow, justAfter, unexpired])).sort()).toEqual(
      [justAfter, unexpired].sort(),
    );
    expect(logs.text()).toContain('slingshot: plans pruned');
  });
});
