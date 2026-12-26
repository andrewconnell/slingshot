import { BREAKDOWN_DIMENSIONS } from '../history/service';
import { AnalyticsError, queryAnalytics } from './analytics';
import {
  ROLLUP_MAX_ROWS,
  addDays,
  breakdownSql,
  clicksSql,
  isDay,
  notFoundSql,
  readBreakdownRows,
  readClickRows,
  readNotFoundRows,
  utcDay,
} from './queries';

// The nightly roll-up of the redirect Worker's events from Analytics
// Engine into D1 (ADR 0026). Each UTC day is replaced whole in one
// batch: its edge rows in click_daily and click_breakdown and its
// not_found_daily rows are deleted and written again, so a re-run never
// adds to a count. This module is the only writer of source = 'edge'
// rows and of not_found_daily, and never touches a source = 'shortio'
// row (that is src/history/service.ts).

/** Complete UTC days each nightly run rolls up again. */
export const ROLLUP_LOOKBACK_DAYS = 3;

/** The oldest day a roll-up may replace; Analytics Engine keeps about 3 months. */
export const ROLLUP_MAX_AGE_DAYS = 80;

/** Rows per INSERT statement of the batch. */
export const ROLLUP_INSERT_CHUNK = 500;

export type RollupFailure = 'too_many_rows' | 'out_of_range';

export class RollupError extends Error {
  readonly code: RollupFailure;

  constructor(code: RollupFailure) {
    super(`Roll-up failed: ${code}`);
    this.name = 'RollupError';
    this.code = code;
  }
}

/** One rolled-up day and the rows inserted into each table. */
export interface RollupResult {
  day: string;
  clicks: number;
  breakdowns: number;
  notFound: number;
}

const DELETES = [
  "DELETE FROM click_daily WHERE date = ?1 AND source = 'edge'",
  "DELETE FROM click_breakdown WHERE period = ?1 AND source = 'edge'",
  'DELETE FROM not_found_daily WHERE date = ?1',
];

// Each insert joins link or domain, so a row for a link or hostname
// that no longer exists is dropped rather than failing the batch.
const INSERT = {
  clicks: `INSERT INTO click_daily (link_id, date, source, clicks)
    SELECT l.id, ?1, 'edge', json_extract(j.value, '$.c')
      FROM json_each(?2) j JOIN link l ON l.id = json_extract(j.value, '$.l')`,
  breakdowns: `INSERT INTO click_breakdown (link_id, period, dimension, value, source, clicks)
    SELECT l.id, ?1, json_extract(j.value, '$.d'), json_extract(j.value, '$.v'), 'edge',
           json_extract(j.value, '$.c')
      FROM json_each(?2) j JOIN link l ON l.id = json_extract(j.value, '$.l')`,
  notFound: `INSERT INTO not_found_daily (domain_id, path, date, hits, last_referrer_host)
    SELECT d.id, json_extract(j.value, '$.p'), ?1, json_extract(j.value, '$.h'),
           json_extract(j.value, '$.r')
      FROM json_each(?2) j JOIN domain d ON d.hostname = json_extract(j.value, '$.n')`,
} as const;

type Table = keyof typeof INSERT;

// One query; more than ROLLUP_MAX_ROWS rows fails the day before any
// row is read.
async function query(env: Env, sql: string): Promise<unknown[]> {
  const rows = await queryAnalytics(env, sql);
  if (rows.length > ROLLUP_MAX_ROWS) {
    throw new RollupError('too_many_rows');
  }
  return rows;
}

function chunks<T>(rows: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += ROLLUP_INSERT_CHUNK) {
    out.push(rows.slice(i, i + ROLLUP_INSERT_CHUNK));
  }
  return out;
}

/**
 * Replaces `day`'s edge clicks, edge breakdowns and not-found rows with
 * what Analytics Engine holds for it. Every query runs before the D1
 * batch, so any failure writes nothing. Refuses today, a later day and
 * a day more than ROLLUP_MAX_AGE_DAYS back, where an empty answer would
 * wipe real rows.
 */
export async function rollupDay(env: Env, day: string, now: Date): Promise<RollupResult> {
  const today = utcDay(now);
  if (!isDay(day) || day >= today || day < addDays(today, -ROLLUP_MAX_AGE_DAYS)) {
    throw new RollupError('out_of_range');
  }

  const rows: Record<Table, unknown[]> = { clicks: [], breakdowns: [], notFound: [] };
  rows.clicks = readClickRows(await query(env, clicksSql(day))).map((r) => ({
    l: r.linkId,
    c: r.clicks,
  }));
  for (const dimension of BREAKDOWN_DIMENSIONS) {
    const read = readBreakdownRows(await query(env, breakdownSql(day, dimension)));
    rows.breakdowns = rows.breakdowns.concat(
      read.map((r) => ({ l: r.linkId, d: dimension, v: r.value, c: r.clicks })),
    );
  }
  rows.notFound = readNotFoundRows(await query(env, notFoundSql(day))).map((r) => ({
    n: r.hostname,
    p: r.path,
    h: r.hits,
    r: r.lastReferrerHost,
  }));

  const db = env.DB;
  const inserts = (Object.keys(INSERT) as Table[]).flatMap((table) =>
    chunks(rows[table]).map((chunk) => ({
      table,
      statement: db.prepare(INSERT[table]).bind(day, JSON.stringify(chunk)),
    })),
  );
  const results = await db.batch([
    ...DELETES.map((sql) => db.prepare(sql).bind(day)),
    ...inserts.map((i) => i.statement),
  ]);

  const result: RollupResult = { day, clicks: 0, breakdowns: 0, notFound: 0 };
  inserts.forEach((insert, i) => {
    result[insert.table] += results[DELETES.length + i]!.meta.changes;
  });
  return result;
}

/**
 * Rolls up the ROLLUP_LOOKBACK_DAYS complete UTC days before `now`,
 * oldest first. A failed day is logged and the others still run; then
 * the run rejects if any day failed. Logs carry the day, counts and a
 * failure code only.
 */
export async function rollupRecent(env: Env, now: Date): Promise<RollupResult[]> {
  const today = utcDay(now);
  const results: RollupResult[] = [];
  let failed = false;
  for (let k = ROLLUP_LOOKBACK_DAYS; k >= 1; k--) {
    const day = addDays(today, -k);
    try {
      const result = await rollupDay(env, day, now);
      results.push(result);
      console.log('slingshot: rollup done', {
        day,
        clicks: result.clicks,
        breakdowns: result.breakdowns,
        notFound: result.notFound,
      });
    } catch (err) {
      failed = true;
      const reason =
        err instanceof AnalyticsError || err instanceof RollupError ? err.code : 'error';
      console.error('slingshot: rollup failed', { day, reason });
    }
  }
  if (failed) {
    throw new Error('slingshot: rollup failed');
  }
  return results;
}
