import { toD1Time } from '../service/d1-errors';

/**
 * Deletes every account's bulk plans that expired at or before `now`,
 * applied or not. It uses the predicate storePlan applies to one
 * account on each dry run, so the nightly run only catches the plans
 * of accounts that stopped making dry runs. Returns the count deleted.
 */
export async function pruneExpiredPlans(db: D1Database, now: Date): Promise<number> {
  const result = await db
    .prepare('DELETE FROM bulk_plan WHERE expires_at <= ?')
    .bind(toD1Time(now))
    .run();
  const plans = result.meta.changes;
  console.log('slingshot: plans pruned', { plans });
  return plans;
}
