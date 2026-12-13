// The not-found report view's data: the narrowed not_found_report
// result and the state of the create-link form. Paths and referrer
// hosts come from anonymous scanners, so they are only ever text.
import { isValidSlug } from '@andrewconnell/slingshot-core/slug';
import type { ToolOutcome } from '../shared/bridge';
import { arr, isObj, num, str, strOrNull } from '../shared/narrow';

export const UNEXPECTED_RESULT = 'The tool returned an unexpected result.';

export interface Row {
  domain: string;
  path: string;
  hits: number;
  lastSeen: string;
  lastReferrerHost: string | null;
}

export interface Report {
  from: string;
  to: string;
  paths: Row[];
}

export interface Creating {
  /** rowKey of the row whose form is open. */
  key: string;
  /** What the user typed, kept so a re-render does not lose it. */
  destination: string;
  error: string | null;
  /** A create_link call is in flight; the form takes no other submit. */
  saving: boolean;
}

export interface State {
  status: 'waiting' | 'ready' | 'error';
  report: Report | null;
  error: string | null;
  creating: Creating | null;
  /** The short URL created for each rowKey. */
  created: Record<string, string>;
}

export const initialState: State = {
  status: 'waiting',
  report: null,
  error: null,
  creating: null,
  created: {},
};

function rowOf(value: unknown): Row | null {
  if (!isObj(value)) return null;
  const domain = str(value, 'domain');
  const path = str(value, 'path');
  const hits = num(value, 'hits');
  const lastSeen = str(value, 'lastSeen');
  const lastReferrerHost = strOrNull(value, 'lastReferrerHost');
  if (
    domain === null ||
    path === null ||
    hits === null ||
    lastSeen === null ||
    lastReferrerHost === undefined
  ) {
    return null;
  }
  return { domain, path, hits, lastSeen, lastReferrerHost };
}

/** The report in a not_found_report result; one malformed row makes it null. */
export function parseReport(data: Record<string, unknown>): Report | null {
  const from = str(data, 'from');
  const to = str(data, 'to');
  const items = arr(data, 'paths');
  if (from === null || to === null || items === null) return null;
  const paths: Row[] = [];
  for (const item of items) {
    const row = rowOf(item);
    if (row === null) return null;
    paths.push(row);
  }
  return { from, to, paths };
}

/** One row per domain and path; slugs are case-sensitive, so is the key. */
export function rowKey(row: Pick<Row, 'domain' | 'path'>): string {
  return `${row.domain}\n${row.path}`;
}

/**
 * The slug a link for this path would have: the path without one
 * leading `/` (the redirect Worker records paths without it, older
 * data may have it), when that is a valid slug; else null.
 */
export function slugOf(path: string): string | null {
  const slug = path.startsWith('/') ? path.slice(1) : path;
  return isValidSlug(slug) ? slug : null;
}

export function findRow(state: State, key: string): Row | undefined {
  return state.report?.paths.find((row) => rowKey(row) === key);
}

/**
 * A new not_found_report result replaces the report and closes any form.
 * Links created for paths still in the report stay shown as created, so
 * a re-delivered result does not offer Create again.
 */
export function withToolResult(state: State, outcome: ToolOutcome): State {
  if (!outcome.ok) return { ...initialState, status: 'error', error: outcome.message };
  const report = parseReport(outcome.data);
  if (report === null) return { ...initialState, status: 'error', error: UNEXPECTED_RESULT };
  const keys = new Set(report.paths.map(rowKey));
  const created = Object.fromEntries(
    Object.entries(state.created).filter(([key]) => keys.has(key)),
  );
  return { ...initialState, status: 'ready', report, created };
}

/** The shortUrl of a create_link result ({ link }), or null. */
export function createdShortUrl(data: Record<string, unknown>): string | null {
  const link = data.link;
  return isObj(link) ? str(link, 'shortUrl') : null;
}
