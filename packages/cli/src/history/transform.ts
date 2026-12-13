import { isObj, type Obj } from '../json.ts';

// The limits of the admin API's PUT /api/links/{id}/history body
// (packages/admin/src/history/service.ts). Whatever the transform
// returns passes them, so one odd statistic cannot fail a whole link.
export const MAX_DAYS = 10000;
export const MAX_BREAKDOWNS = 2000;
export const MAX_VALUE = 200;
export const MAX_COUNT = 2147483647;

const CONTROL = /[\u0000-\u001f\u007f]/;
// an unpaired surrogate; with the u flag a whole pair does not match
const LONE_SURROGATE = /\p{Cs}/u;

export interface Day {
  date: string;
  clicks: number;
}

export interface BreakdownRow {
  dimension: string;
  value: string;
  clicks: number;
}

export type SeriesFailure = 'no-series' | 'not-daily' | 'duplicate-day' | 'bad-count';

export type DailySeries =
  | { ok: true; daily: Day[]; seriesClicks: number }
  | { ok: false; reason: SeriesFailure };

export type SeriesPoints =
  | { ok: true; points: Day[]; seriesClicks: number }
  | { ok: false; reason: SeriesFailure };

/** A count as short.io sends it: a whole number, or a string of digits. */
function readCount(x: unknown): number | null {
  if (typeof x === 'string' && /^\d+$/.test(x)) return Number(x);
  if (typeof x === 'number' && Number.isSafeInteger(x) && x >= 0) return x;
  return null;
}

// a date, or a date-time that may carry a zero offset; the request asks
// for tz=UTC, so a date-time without an offset is UTC too
const POINT_X =
  /^(\d{4})-(\d{1,2})-(\d{1,2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]00:?00)?)?$/;

/** `YYYY-MM-DD` for a UTC midnight, else null. */
function dayOf(x: unknown): string | null {
  const match = typeof x === 'string' ? POINT_X.exec(x) : null;
  if (match === null) return null;
  const [, y, m, d, hh = '00', mm = '00', ss = '00', fraction = '0'] = match;
  if (Number(hh) + Number(mm) + Number(ss) + Number(fraction) !== 0) {
    return null;
  }
  const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  const iso = date.toISOString().slice(0, 10);
  // Date.UTC rolls an impossible day (02-30) into the next month
  return iso === `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`
    ? iso
    : null;
}

/**
 * Every point of short.io's click series, days without clicks
 * included, sorted by day: `clickStatistics.datasets[0].data`, each
 * `x` a UTC midnight and each `y` a whole number of clicks.
 */
export function readSeriesPoints(stats: unknown): SeriesPoints {
  const chart = isObj(stats) ? stats.clickStatistics : undefined;
  const datasets = isObj(chart) ? chart.datasets : undefined;
  const first: unknown = Array.isArray(datasets) ? datasets[0] : undefined;
  const data = isObj(first) ? first.data : undefined;
  if (!Array.isArray(data)) return { ok: false, reason: 'no-series' };
  const points: Day[] = [];
  const seen = new Set<string>();
  let seriesClicks = 0;
  for (const point of data as unknown[]) {
    const date = isObj(point) ? dayOf(point.x) : null;
    if (date === null) return { ok: false, reason: 'not-daily' };
    if (seen.has(date)) return { ok: false, reason: 'duplicate-day' };
    seen.add(date);
    const clicks = readCount((point as Obj).y);
    if (clicks === null || clicks > MAX_COUNT) {
      return { ok: false, reason: 'bad-count' };
    }
    seriesClicks += clicks;
    points.push({ date, clicks });
  }
  points.sort((a, b) => (a.date < b.date ? -1 : 1));
  return { ok: true, points, seriesClicks };
}

/** The daily series without the days that have no clicks. */
export function readDailySeries(stats: unknown): DailySeries {
  const series = readSeriesPoints(stats);
  if (!series.ok) return series;
  return {
    ok: true,
    daily: series.points.filter((day) => day.clicks > 0),
    seriesClicks: series.seriesClicks,
  };
}

/**
 * At most 10000 days, the latest ones (the series is sorted), and how
 * many earlier days were left out.
 */
export function capDays(daily: Day[]): { daily: Day[]; dropped: number } {
  const dropped = Math.max(0, daily.length - MAX_DAYS);
  return { daily: daily.slice(dropped), dropped };
}

// short.io's breakdown lists and the dimensions Slingshot keeps them
// as; city, social and the utm_* lists stay in the archive only
const DIMENSIONS = [
  ['country', 'country'],
  ['referer', 'referrer_host'],
  ['browser', 'browser'],
  ['os', 'os'],
  ['device', 'device_class'],
] as const;

/**
 * The first 200 UTF-16 code units, never splitting a surrogate pair,
 * trimmed again so a cut that ends in spaces is what the endpoint
 * stores (it trims before it checks for duplicates).
 */
function cutValue(value: string): string {
  if (value.length <= MAX_VALUE) return value;
  const last = value.charCodeAt(MAX_VALUE - 1);
  const end = last >= 0xd800 && last <= 0xdbff ? MAX_VALUE - 1 : MAX_VALUE;
  return value.slice(0, end).trimEnd();
}

/**
 * The item's property named like its list, else its first other
 * string property; trimmed and cut to 200 characters, and null when
 * it is empty or holds a control character or a lone surrogate (the
 * endpoint refuses both).
 */
function valueOf(item: Obj, list: string): string | null {
  const own = item[list];
  const raw =
    typeof own === 'string'
      ? own
      : Object.values(item).find((v) => typeof v === 'string');
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  return value === '' || CONTROL.test(value) || LONE_SURROGATE.test(value)
    ? null
    : cutValue(value);
}

/** Most clicks first, then by dimension, then by value. */
function byRank(a: BreakdownRow, b: BreakdownRow): number {
  if (a.clicks !== b.clicks) return b.clicks - a.clicks;
  if (a.dimension !== b.dimension) return a.dimension < b.dimension ? -1 : 1;
  return a.value < b.value ? -1 : 1;
}

/**
 * The whole-period breakdowns the history endpoint takes. An item
 * without a usable value or whose `score` is not a whole number (or a
 * string of digits) is skipped; values equal after the cut are summed;
 * rows without clicks are left out. Past 2000 rows, the 2000 with the
 * most clicks are kept and `dropped` counts the rest, which stay in
 * the archived stats file.
 */
export function readBreakdowns(stats: unknown): {
  rows: BreakdownRow[];
  dropped: number;
} {
  const summed = new Map<string, BreakdownRow>();
  for (const [list, dimension] of DIMENSIONS) {
    const items = isObj(stats) ? stats[list] : undefined;
    if (!Array.isArray(items)) continue;
    for (const item of items as unknown[]) {
      if (!isObj(item)) continue;
      const value = valueOf(item, list);
      // a whole number, or a string of digits, as short.io's counts
      const score = readCount(item.score);
      if (value === null || score === null || score === 0) continue;
      const key = `${dimension}\u0000${value}`;
      const row = summed.get(key) ?? { dimension, value, clicks: 0 };
      // the endpoint's largest count; short.io's are far below it
      row.clicks = Math.min(MAX_COUNT, row.clicks + score);
      summed.set(key, row);
    }
  }
  const rows = [...summed.values()];
  if (rows.length <= MAX_BREAKDOWNS) return { rows, dropped: 0 };
  const kept = new Set(rows.toSorted(byRank).slice(0, MAX_BREAKDOWNS));
  return {
    rows: rows.filter((row) => kept.has(row)),
    dropped: rows.length - MAX_BREAKDOWNS,
  };
}

/** short.io's whole-period totals, or null where unreadable. */
export function readTotals(stats: unknown): {
  totalClicks: number | null;
  humanClicks: number | null;
} {
  const o = isObj(stats) ? stats : {};
  return {
    totalClicks: readCount(o.totalClicks),
    humanClicks: readCount(o.humanClicks),
  };
}
