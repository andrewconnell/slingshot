// The stats chart: clicks per day for a link, tag or domain with the
// short.io cutover marked, opened by get_stats. The range form re-reads
// get_stats through the host; the view writes nothing.
import { type Html, html } from '../shared/html';
import type { ViewSpec } from '../shared/mount';
import { bucketDays, cutoverMarks, renderChart } from './chart';
import {
  type Breakdowns,
  type Dimension,
  DIMENSIONS,
  initialState,
  isDay,
  type State,
  type Subject,
  subjectArgs,
  withToolResult,
} from './model';

const LABELS: Record<Dimension, string> = {
  country: 'Country',
  referrer_host: 'Referrer',
  browser: 'Browser',
  os: 'System',
  device_class: 'Device',
};

// Text only: a short URL is never a link (no href from tool data).
function heading(subject: Subject): string {
  switch (subject.kind) {
    case 'link':
      return subject.shortUrl;
    case 'tag':
      return `Tag ${subject.name}`;
    case 'domain':
      return subject.hostname;
  }
}

// One table per dimension that has rows, under one heading; nothing
// when every dimension is empty.
function tables(title: string, breakdowns: Breakdowns): Html | null {
  const shown = DIMENSIONS.filter((dimension) => breakdowns[dimension].length > 0);
  if (shown.length === 0) return null;
  const rendered = shown.map(
    (dimension) => html`<table>
      <thead><tr><th>${LABELS[dimension]}</th><th>Clicks</th></tr></thead>
      <tbody>${breakdowns[dimension].map(
        (row) => html`<tr><td>${row.value === '' ? '—' : row.value}</td><td>${row.clicks}</td></tr>`,
      )}</tbody>
    </table>`,
  );
  return html`<h2>${title}</h2>${rendered}`;
}

export function render(state: State): Html {
  const stats = state.stats;
  const error = state.error === null ? null : html`<p class="error">${state.error}</p>`;
  if (stats === null) return error ?? html`<p class="muted">Waiting for the statistics.</p>`;
  const buckets = bucketDays(stats.daily, stats.from, stats.to);
  const marks = cutoverMarks(buckets, stats.cutovers);
  const { clicks, edge, shortio } = stats.totals;
  return html`<h1>${heading(stats.subject)}</h1>
    <p>${clicks} ${clicks === 1 ? 'click' : 'clicks'} (edge ${edge}, short.io ${shortio})</p>
    <form data-action="range" class="range">
      <label>From <input name="from" type="date" required value="${state.range.from}"></label>
      <label>To <input name="to" type="date" required value="${state.range.to}"></label>
      ${
        state.loading
          ? html`<button type="submit" disabled>Loading…</button>`
          : html`<button type="submit">Show</button>`
      }
    </form>
    ${error}
    ${renderChart(buckets, marks)}
    <p class="muted legend"><span class="swatch bar-edge"></span> Edge · <span class="swatch bar-shortio"></span> short.io${
      marks.length > 0 ? html` · <span class="cutover">┆</span> short.io cutover` : null
    }</p>
    ${tables(`Top values, ${stats.from} to ${stats.to}`, stats.breakdowns)}
    ${tables('Imported from short.io (whole period)', stats.importedBreakdowns)}`;
}

export const statsView: ViewSpec<State> = {
  initial: initialState,
  render,
  toolResult: withToolResult,
  actions: {
    range: async (ctx) => {
      const { stats, loading } = ctx.state;
      if (stats === null || loading) return;
      const range = { from: ctx.form.from ?? '', to: ctx.form.to ?? '' };
      if (!isDay(range.from) || !isDay(range.to)) {
        ctx.set({ ...ctx.state, range, error: 'Enter a start and an end date.' });
        return;
      }
      ctx.set({ ...ctx.state, range, error: null, loading: true });
      const outcome = await ctx.bridge.callTool('get_stats', {
        ...subjectArgs(stats.subject),
        ...range,
      });
      ctx.set(withToolResult(ctx.state, outcome));
    },
  },
};
