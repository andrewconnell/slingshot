// The clicks-per-day chart: days grouped into at most 180 bars, each
// stacking short.io clicks under edge clicks, with a dashed line where
// a domain moved from short.io to Slingshot. An SVG built through the
// escaping `html` tag; domains come from tool data.
import { type Html, html } from '../shared/html';

export const MAX_BARS = 180;
export const DAY_MS = 86_400_000;

export type Bucket = { start: string; end: string; edge: number; shortio: number };

export type Mark = { index: number; domain: string; date: string };

/** Milliseconds of a YYYY-MM-DD day at 00:00 UTC (NaN when it is not one). */
export function dayMs(day: string): number {
  return Date.parse(`${day}T00:00:00.000Z`);
}

/** The YYYY-MM-DD UTC day of a time. */
export function dayOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * The days from `from` to `to` (inclusive) in contiguous buckets of
 * ceil(days / maxBars) days from `from`, the last one possibly shorter,
 * with the clicks of `daily` summed in. A day outside the range is left
 * out.
 */
export function bucketDays(
  daily: ReadonlyArray<{ date: string; edge: number; shortio: number }>,
  from: string,
  to: string,
  maxBars = MAX_BARS,
): Bucket[] {
  const start = dayMs(from);
  const days = Math.round((dayMs(to) - start) / DAY_MS) + 1;
  const size = Math.ceil(days / maxBars);
  const buckets: Bucket[] = [];
  for (let first = 0; first < days; first += size) {
    const last = Math.min(first + size, days) - 1;
    buckets.push({
      start: dayOf(start + first * DAY_MS),
      end: dayOf(start + last * DAY_MS),
      edge: 0,
      shortio: 0,
    });
  }
  for (const day of daily) {
    const offset = Math.round((dayMs(day.date) - start) / DAY_MS);
    // a day after `to` can still fall in the last bucket's index range
    // when that bucket is shorter, so check the offset, not the bucket
    if (!(offset >= 0 && offset < days)) continue;
    const bucket = buckets[Math.floor(offset / size)] as Bucket;
    bucket.edge += day.edge;
    bucket.shortio += day.shortio;
  }
  return buckets;
}

/** The bucket each cutover falls in; a cutover outside the buckets is left out. */
export function cutoverMarks(
  buckets: readonly Bucket[],
  cutovers: ReadonlyArray<{ domain: string; date: string }>,
): Mark[] {
  const marks: Mark[] = [];
  for (const { domain, date } of cutovers) {
    const index = buckets.findIndex((b) => b.start <= date && date <= b.end);
    if (index >= 0) marks.push({ index, domain, date });
  }
  return marks;
}

// Each cutover label gets its own line above the plot, so two domains'
// labels never overlap. There are at most MAX_LABEL_LINES lines: with
// more cutovers, the last line says how many more there are, and their
// dashed lines have no label of their own, so the plot keeps its room.
const MARGIN = 4;
const LABEL_LINE = 12;
const MAX_LABEL_LINES = 3;

const round = (n: number): number => Math.round(n * 100) / 100;

export function renderChart(
  buckets: readonly Bucket[],
  marks: readonly Mark[],
  width = 640,
  height = 200,
): Html {
  if (buckets.length === 0) return html`<p class="muted">No days to chart.</p>`;
  const from = (buckets[0] as Bucket).start;
  const to = (buckets[buckets.length - 1] as Bucket).end;
  const labelled = marks.length <= MAX_LABEL_LINES ? marks.length : MAX_LABEL_LINES - 1;
  const top = MARGIN + LABEL_LINE * Math.min(marks.length, MAX_LABEL_LINES);
  const plot = height - top;
  const max = Math.max(1, ...buckets.map((b) => b.edge + b.shortio));
  const step = width / buckets.length;
  const bars = buckets.map((b, i) => {
    const x = round(i * step + step * 0.05);
    const w = round(step * 0.9);
    const shortio = (b.shortio / max) * plot;
    const edge = (b.edge / max) * plot;
    return html`<g><title>${b.start} to ${b.end}: ${b.edge} edge, ${b.shortio} short.io</title><rect class="bar-shortio" x="${x}" y="${round(height - shortio)}" width="${w}" height="${round(shortio)}"></rect><rect class="bar-edge" x="${x}" y="${round(height - shortio - edge)}" width="${w}" height="${round(edge)}"></rect></g>`;
  });
  const xOf = (mark: Mark): number => round((mark.index + 0.5) * step);
  // a label right of the middle ends at its line, so it stays inside
  const anchorOf = (x: number): string => (x < width / 2 ? 'start' : 'end');
  const baselineOf = (line: number): number => MARGIN + LABEL_LINE * line - 2;
  const lines = marks.map((mark, k) => {
    const x = xOf(mark);
    if (k >= labelled) {
      return html`<line class="cutover" x1="${x}" y1="${top}" x2="${x}" y2="${height}"></line>`;
    }
    const baseline = baselineOf(k + 1);
    return html`<line class="cutover" x1="${x}" y1="${baseline + 2}" x2="${x}" y2="${height}"></line><text class="cutover-label" x="${x}" y="${baseline}" text-anchor="${anchorOf(x)}">short.io → Slingshot, ${mark.domain}, ${mark.date}</text>`;
  });
  const first = marks[labelled];
  const more =
    first === undefined
      ? null
      : html`<text class="cutover-label" x="${xOf(first)}" y="${baselineOf(MAX_LABEL_LINES)}" text-anchor="${anchorOf(xOf(first))}">+${marks.length - labelled} more cutovers</text>`;
  return html`<svg class="chart" role="img" aria-label="Clicks per day from ${from} to ${to}" viewBox="0 0 ${width} ${height}" width="100%">${bars}${lines}${more}</svg>`;
}
