import { pruneExpiredPlans } from '../bulk/prune';
import { checkLinkHealth } from '../links/health';
import { rollupRecent } from '../rollup/service';

// UTC cron expressions. cloudflare.config.ts lists the same strings
// as triggers, and scripts/worker-config.test.mts keeps the two in step.
export const CRON_HEALTH = '15 * * * *';
export const CRON_NIGHTLY = '30 2 * * *';

export interface Job {
  name: 'health' | 'rollup' | 'prune-plans';
  run(env: Env, now: Date): Promise<unknown>;
}

const health: Job = { name: 'health', run: (env, now) => checkLinkHealth(env, now) };
const rollup: Job = { name: 'rollup', run: (env, now) => rollupRecent(env, now) };
const prunePlans: Job = {
  name: 'prune-plans',
  run: (env, now) => pruneExpiredPlans(env.DB, now),
};

export const JOBS: Readonly<Record<string, readonly Job[]>> = {
  [CRON_HEALTH]: [health],
  [CRON_NIGHTLY]: [rollup, prunePlans],
};

/**
 * Runs every job of a cron expression, in order, even when one fails.
 * A failed job logs its name only, never the error, which can carry a
 * URL or SQL. Then the run rejects so the cron event shows an
 * exception. An unknown expression is a failure too.
 */
export async function runScheduled(cron: string, env: Env, now: Date): Promise<void> {
  // own keys only: an inherited key such as `constructor` is unknown too
  const jobs = Object.hasOwn(JOBS, cron) ? JOBS[cron] : undefined;
  if (jobs === undefined) {
    console.error('slingshot: unknown cron');
    throw new Error('slingshot: scheduled job failed');
  }
  let failed = false;
  for (const job of jobs) {
    try {
      await job.run(env, now);
    } catch {
      failed = true;
      console.error('slingshot: job failed', { job: job.name });
    }
  }
  if (failed) {
    throw new Error('slingshot: scheduled job failed');
  }
}
