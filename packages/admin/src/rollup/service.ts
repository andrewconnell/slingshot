import { BREAKDOWN_DIMENSIONS } from '../history/service';
import { AnalyticsError, datasetExists, queryAnalytics } from './analytics';
import {
  EVENTS_DATASET,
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

/**
 * One rolled-up day and the rows inserted into each table. `noEvents`
 * is set when the events dataset does not exist yet: the redirect
 * Worker has recorded nothing, so the day was left untouched.
 */
export interface RollupResult {
  day: string;
  clicks: number;
  breakdowns: number;
  notFound: number;
  noEvents?: true;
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

// Reads every query of `day` before anything is written.
async function readDay(env: Env, day: string): Promise<Record<Table, unknown[]>> {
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
  return rows;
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

  let rows: Record<Table, unknown[]>;
  try {
    rows = await readDay(env, day);
  } catch (err) {
    // Before the redirect Worker's first event the dataset has no
    // columns, so every query fails with 422. That day has no events:
    // write nothing, as a D1 batch could only clear rows.
    if (
      err instanceof AnalyticsError &&
      err.code === 'status' &&
      err.status === 422 &&
      !(await datasetExists(env, EVENTS_DATASET))
    ) {
      return { day, clicks: 0, breakdowns: 0, notFound: 0, noEvents: true };
    }
    throw err;
  }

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
 * the run rejects if any day failed. Logs carry the day, counts, a
 * failure code and an HTTP status only.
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
        ...(result.noEvents ? { noEvents: true } : {}),
      });
    } catch (err) {
      failed = true;
      const reason =
        err instanceof AnalyticsError || err instanceof RollupError ? err.code : 'error';
      // the HTTP status of a non-2xx answer: a number, never a secret
      const status = err instanceof AnalyticsError ? err.status : null;
      console.error('slingshot: rollup failed', {
        day,
        reason,
        ...(status === null ? {} : { status }),
      });
    }
  }
  if (failed) {
    throw new Error('slingshot: rollup failed');
  }
  return results;
}
