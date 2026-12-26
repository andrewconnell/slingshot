import { probeDestination } from '../health/probe';
import { mapLimit } from '../health/pool';
import { HEALTHY_STATUS } from '../reports/service';
import { toD1Time } from '../service/d1-errors';

// The hourly health check (ADR 0027): each run probes the links that
// are due, oldest check first, and writes only the three health
// columns. It scans every account, like the roll-up.

export const HEALTH_BATCH_SIZE = 100;
// 20 hours: an hourly run rechecks a link a little under a day later
export const HEALTH_RECHECK_MS = 72000000;
export const HEALTH_CONCURRENCY = 6;

export interface HealthCheckResult {
  checked: number;
  problems: number;
  written: number;
}

interface DueLink {
  id: string;
  destination: string;
}

/**
 * Probes up to one batch of due links (never checked, or last checked
 * HEALTH_RECHECK_MS ago or more; expired links are skipped, scheduled
 * ones are not) and records each result. A row is written only while
 * its destination is still the one probed, so a link edited or deleted
 * during the run keeps the reset its edit gave it. Writes no
 * updated_at and no change_log row: health is not a user change.
 */
export async function checkLinkHealth(
  env: Env,
  now: Date,
  opts: { batchSize?: number } = {},
): Promise<HealthCheckResult> {
  const stamp = toD1Time(now);
  const due = toD1Time(new Date(now.getTime() - HEALTH_RECHECK_MS));
  const { results } = await env.DB.prepare(
    `SELECT l.id, l.destination FROM link l
      WHERE (l.expires_at IS NULL OR l.expires_at > ?1)
        AND (l.health_checked_at IS NULL OR l.health_checked_at <= ?2)
      ORDER BY l.health_checked_at, l.id
      LIMIT ?3`,
  )
    .bind(stamp, due, opts.batchSize ?? HEALTH_BATCH_SIZE)
    .all<DueLink>();
  if (results.length === 0) {
    console.log('slingshot: health check done', { checked: 0, problems: 0 });
    return { checked: 0, problems: 0, written: 0 };
  }

  const probed = await mapLimit(results, HEALTH_CONCURRENCY, (row) =>
    probeDestination(row.destination),
  );
  const problems = probed.filter((r) => r.status !== HEALTHY_STATUS).length;
  const written = await env.DB.batch(
    results.map((row, i) =>
      env.DB.prepare(
        `UPDATE link SET health_status = ?, health_http_status = ?, health_checked_at = ?
          WHERE id = ? AND destination = ?`,
      ).bind(probed[i]!.status, probed[i]!.httpStatus, stamp, row.id, row.destination),
    ),
  );
  console.log('slingshot: health check done', { checked: results.length, problems });
  return {
    checked: results.length,
    problems,
    written: written.reduce((sum, r) => sum + r.meta.changes, 0),
  };
}
