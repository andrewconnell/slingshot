import { EVENT_BLOBS } from '@andrewconnell/slingshot-core';
import type { BREAKDOWN_DIMENSIONS } from '../history/service';
import { Day } from '../service/schemas';
import { AnalyticsError } from './analytics';

// The Analytics Engine SQL of the nightly roll-up, and the readers of
// its answers. A click is an event with a link id, outcome redirect or
// expired, and bot class human; a not-found row is an event with
// outcome not-found and no link id, of any bot class (ADR 0026).

/** The redirect Worker's Analytics Engine dataset. */
export const EVENTS_DATASET = 'slingshot_events';

export type EventField = (typeof EVENT_BLOBS)[number];
export type BreakdownDimension = (typeof BREAKDOWN_DIMENSIONS)[number];

/** The blob column that holds an event field. */
export function eventColumn(field: EventField): string {
  return `blob${EVENT_BLOBS.indexOf(field) + 1}`;
}

/** The most rows one query may answer; each asks for one more. */
export const ROLLUP_MAX_ROWS = 10000;

/** The event field behind each click_breakdown dimension. */
export const BREAKDOWN_FIELDS: Readonly<Record<BreakdownDimension, EventField>> = Object.freeze({
  country: 'country',
  referrer_host: 'referrerHost',
  browser: 'browser',
  os: 'os',
  device_class: 'device',
});

/** The UTC day of a time, `YYYY-MM-DD`. */
export function utcDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** The day `n` days after `day` (before it when `n` is negative). */
export function addDays(day: string, n: number): string {
  return utcDay(new Date(Date.parse(`${day}T00:00:00.000Z`) + n * 86400000));
}

/** Whether `day` is a real calendar day written `YYYY-MM-DD`. */
export function isDay(day: string): boolean {
  return Day.safeParse(day).success;
}

const LINK_ID = eventColumn('linkId');
const OUTCOME = eventColumn('outcome');
const BOT = eventColumn('bot');

// The day's bounds as unix seconds, which are UTC. The time zone a
// date string takes in Analytics Engine SQL is undocumented, so the
// bounds are toDateTime(<unix seconds>), never a string (ADR 0026).
function dayBounds(day: string): string {
  if (!isDay(day)) {
    throw new RangeError('invalid day');
  }
  const start = Date.parse(`${day}T00:00:00.000Z`) / 1000;
  const end = Date.parse(`${addDays(day, 1)}T00:00:00.000Z`) / 1000;
  return `timestamp >= toDateTime(${start}) AND timestamp < toDateTime(${end})`;
}

const CLICK_FILTER = `AND ${LINK_ID} != '' AND ${OUTCOME} IN ('redirect', 'expired') AND ${BOT} = 'human'`;
const LIMIT = `LIMIT ${ROLLUP_MAX_ROWS + 1}`;

// GROUP BY names the blob columns; ORDER BY names the select
// aliases. Analytics Engine SQL refuses ORDER BY on a blob column
// with HTTP 422 ("unable to find type of column"), with or without
// rows. The aliases are also the row shape the readers below parse.

/** Clicks per link on `day`. */
export function clicksSql(day: string): string {
  return [
    `SELECT ${LINK_ID} AS link_id, SUM(_sample_interval) AS clicks`,
    `FROM ${EVENTS_DATASET}`,
    `WHERE ${dayBounds(day)}`,
    CLICK_FILTER,
    `GROUP BY ${LINK_ID} ORDER BY link_id ${LIMIT}`,
  ].join('\n');
}

/** Clicks per link and value of one dimension on `day`, empty values skipped. */
export function breakdownSql(day: string, dimension: BreakdownDimension): string {
  const column = eventColumn(BREAKDOWN_FIELDS[dimension]);
  return [
    `SELECT ${LINK_ID} AS link_id, ${column} AS value, SUM(_sample_interval) AS clicks`,
    `FROM ${EVENTS_DATASET}`,
    `WHERE ${dayBounds(day)}`,
    `${CLICK_FILTER} AND ${column} != ''`,
    `GROUP BY ${LINK_ID}, ${column} ORDER BY link_id, value ${LIMIT}`,
  ].join('\n');
}

/** Hits per hostname and unknown path on `day`, with the latest referrer. */
export function notFoundSql(day: string): string {
  const hostname = eventColumn('hostname');
  const path = eventColumn('path');
  return [
    `SELECT ${hostname} AS hostname, ${path} AS path, SUM(_sample_interval) AS hits, argMax(${eventColumn('referrerHost')}, timestamp) AS last_referrer_host`,
    `FROM ${EVENTS_DATASET}`,
    `WHERE ${dayBounds(day)}`,
    `AND ${OUTCOME} = 'not-found' AND ${LINK_ID} = ''`,
    `GROUP BY ${hostname}, ${path} ORDER BY hostname, path ${LIMIT}`,
  ].join('\n');
}

const DIGITS = /^\d{1,15}$/;

/**
 * A count from Analytics Engine: a non-negative safe integer, or a
 * string of 1 to 15 digits (64-bit sums come quoted). `null` otherwise.
 */
export function readCount(x: unknown): number | null {
  if (typeof x === 'number') {
    return Number.isSafeInteger(x) && x >= 0 ? x : null;
  }
  if (typeof x === 'string' && DIGITS.test(x)) {
    return Number(x);
  }
  return null;
}

// The string fields and the count of a row, or AnalyticsError malformed.
function readRow<K extends string>(
  row: unknown,
  keys: readonly K[],
  countKey: string,
): { fields: Record<K, string>; count: number } {
  const record = (typeof row === 'object' && row !== null ? row : {}) as Record<string, unknown>;
  const fields = {} as Record<K, string>;
  for (const key of keys) {
    const value = record[key];
    if (typeof value !== 'string') {
      throw new AnalyticsError('malformed');
    }
    fields[key] = value;
  }
  const count = readCount(record[countKey]);
  if (count === null) {
    throw new AnalyticsError('malformed');
  }
  return { fields, count };
}

/** Rows of clicksSql; rows with 0 clicks are dropped. */
export function readClickRows(data: unknown[]): Array<{ linkId: string; clicks: number }> {
  return data.flatMap((row) => {
    const { fields, count } = readRow(row, ['link_id'], 'clicks');
    return count === 0 ? [] : [{ linkId: fields.link_id, clicks: count }];
  });
}

/** Rows of breakdownSql; rows with 0 clicks are dropped. */
export function readBreakdownRows(
  data: unknown[],
): Array<{ linkId: string; value: string; clicks: number }> {
  return data.flatMap((row) => {
    const { fields, count } = readRow(row, ['link_id', 'value'], 'clicks');
    return count === 0 ? [] : [{ linkId: fields.link_id, value: fields.value, clicks: count }];
  });
}

/** Rows of notFoundSql; rows with 0 hits are dropped, an empty referrer is null. */
export function readNotFoundRows(data: unknown[]): Array<{
  hostname: string;
  path: string;
  hits: number;
  lastReferrerHost: string | null;
}> {
  return data.flatMap((row) => {
    const { fields, count } = readRow(
      row,
      ['hostname', 'path', 'last_referrer_host'],
      'hits',
    );
    return count === 0
      ? []
      : [
          {
            hostname: fields.hostname,
            path: fields.path,
            hits: count,
            lastReferrerHost: fields.last_referrer_host === '' ? null : fields.last_referrer_host,
          },
        ];
  });
}
