// The stats chart view's data: the narrowed get_stats result and the
// state of the range form.
import type { ToolOutcome } from '../shared/bridge';
import { isObj, num, str } from '../shared/narrow';
import { dayMs, dayOf } from './chart';

export const UNEXPECTED_RESULT = 'The tool returned an unexpected result.';

export const DIMENSIONS = ['country', 'referrer_host', 'browser', 'os', 'device_class'] as const;

export type Dimension = (typeof DIMENSIONS)[number];

export type Subject =
  | { kind: 'link'; id: string; shortUrl: string }
  | { kind: 'tag'; name: string }
  | { kind: 'domain'; hostname: string };

export type Breakdowns = Record<Dimension, Array<{ value: string; clicks: number }>>;

export interface StatsData {
  subject: Subject;
  from: string;
  to: string;
  totals: { clicks: number; edge: number; shortio: number };
  daily: Array<{ date: string; edge: number; shortio: number }>;
  cutovers: Array<{ domain: string; date: string }>;
  breakdowns: Breakdowns;
  importedBreakdowns: Breakdowns;
}

export interface State {
  stats: StatsData | null;
  /** The last tool error; shown above the chart, which stays. */
  error: string | null;
  /** The range the form shows: the one charted, or the one asked for. */
  range: { from: string; to: string };
  /** A get_stats call for a new range is in flight. */
  loading: boolean;
}

export const initialState: State = {
  stats: null,
  error: null,
  range: { from: '', to: '' },
  loading: false,
};

/** A real YYYY-MM-DD day (2027-02-30 is not one). */
export function isDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const ms = dayMs(value);
  return !Number.isNaN(ms) && dayOf(ms) === value;
}

function subjectOf(value: unknown): Subject | null {
  if (!isObj(value)) return null;
  if (value.kind === 'link') {
    const id = str(value, 'id');
    const shortUrl = str(value, 'shortUrl');
    return id !== null && shortUrl !== null ? { kind: 'link', id, shortUrl } : null;
  }
  if (value.kind === 'tag') {
    const name = str(value, 'name');
    return name !== null ? { kind: 'tag', name } : null;
  }
  if (value.kind === 'domain') {
    const hostname = str(value, 'hostname');
    return hostname !== null ? { kind: 'domain', hostname } : null;
  }
  return null;
}

// Every item through `item`; one item that is not an object or that
// `item` refuses makes the whole list null.
function listOf<T>(value: unknown, item: (o: Record<string, unknown>) => T | null): T[] | null {
  if (!Array.isArray(value)) return null;
  const out: T[] = [];
  for (const entry of value as unknown[]) {
    const parsed = isObj(entry) ? item(entry) : null;
    if (parsed === null) return null;
    out.push(parsed);
  }
  return out;
}

function dayOfStats(o: Record<string, unknown>): StatsData['daily'][number] | null {
  const edge = num(o, 'edge');
  const shortio = num(o, 'shortio');
  return isDay(o.date) && edge !== null && shortio !== null ? { date: o.date, edge, shortio } : null;
}

function cutoverOf(o: Record<string, unknown>): StatsData['cutovers'][number] | null {
  const domain = str(o, 'domain');
  return domain !== null && isDay(o.date) ? { domain, date: o.date } : null;
}

function breakdownRowOf(o: Record<string, unknown>): { value: string; clicks: number } | null {
  const value = str(o, 'value');
  const clicks = num(o, 'clicks');
  return value !== null && clicks !== null ? { value, clicks } : null;
}

function breakdownsOf(value: unknown): Breakdowns | null {
  if (!isObj(value)) return null;
  const out: Partial<Breakdowns> = {};
  for (const dimension of DIMENSIONS) {
    const rows = listOf(value[dimension], breakdownRowOf);
    if (rows === null) return null;
    out[dimension] = rows;
  }
  return out as Breakdowns;
}

function totalsOf(value: unknown): StatsData['totals'] | null {
  if (!isObj(value)) return null;
  const clicks = num(value, 'clicks');
  const edge = num(value, 'edge');
  const shortio = num(value, 'shortio');
  return clicks !== null && edge !== null && shortio !== null ? { clicks, edge, shortio } : null;
}

/** The statistics in a get_stats result; any malformed part makes it null. */
export function parseStats(data: Record<string, unknown>): StatsData | null {
  const { from, to } = data;
  if (!isDay(from) || !isDay(to) || from > to) return null;
  const subject = subjectOf(data.subject);
  const totals = totalsOf(data.totals);
  const daily = listOf(data.daily, dayOfStats);
  const cutovers = listOf(data.cutovers, cutoverOf);
  const breakdowns = breakdownsOf(data.breakdowns);
  const importedBreakdowns = breakdownsOf(data.importedBreakdowns);
  if (
    subject === null ||
    totals === null ||
    daily === null ||
    cutovers === null ||
    breakdowns === null ||
    importedBreakdowns === null
  ) {
    return null;
  }
  return { subject, from, to, totals, daily, cutovers, breakdowns, importedBreakdowns };
}

/** The get_stats arguments that name the subject again. */
export function subjectArgs(subject: Subject): Record<string, string> {
  switch (subject.kind) {
    case 'link':
      return { link: subject.id };
    case 'tag':
      return { tag: subject.name };
    case 'domain':
      return { domain: subject.hostname };
  }
}

/**
 * A get_stats result, from the host or from the range form: new
 * statistics replace the chart; an error keeps the chart and the range
 * the user typed, and shows the message.
 */
export function withToolResult(state: State, outcome: ToolOutcome): State {
  if (!outcome.ok) return { ...state, error: outcome.message, loading: false };
  const stats = parseStats(outcome.data);
  if (stats === null) return { ...state, error: UNEXPECTED_RESULT, loading: false };
  return { stats, error: null, range: { from: stats.from, to: stats.to }, loading: false };
}
