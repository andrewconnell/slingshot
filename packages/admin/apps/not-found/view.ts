// The not-found report: a table of the paths that answered not found,
// opened by not_found_report. Each path that is a valid slug gets a
// "Create link" button, which opens a form for the destination (a link
// needs one, so it cannot be a single click) and calls create_link.
import { type Html, html } from '../shared/html';
import type { ViewSpec } from '../shared/mount';
import {
  type Creating,
  createdShortUrl,
  findRow,
  initialState,
  type Row,
  rowKey,
  slugOf,
  type State,
  UNEXPECTED_RESULT,
  withToolResult,
} from './model';

function createForm(slug: string, creating: Creating): Html {
  return html`<form data-action="create">
    <label>Destination for ${slug}
      <input name="destination" type="url" required placeholder="https://" value="${creating.destination}">
    </label>
    ${
      creating.saving
        ? html`<button type="submit" disabled>Saving…</button>`
        : html`<button type="submit">Save</button>
            <button type="button" data-action="cancel">Cancel</button>`
    }
    ${creating.error !== null ? html`<p class="error">${creating.error}</p>` : null}
  </form>`;
}

function actionCell(state: State, row: Row): Html {
  const key = rowKey(row);
  if (Object.hasOwn(state.created, key)) return html`Created ${state.created[key]}`;
  const slug = slugOf(row.path);
  if (slug === null) return html`<span class="muted">Not a valid slug</span>`;
  if (state.creating?.key === key) return createForm(slug, state.creating);
  return html`<button type="button" data-action="start" data-key="${key}">Create link</button>`;
}

export function render(state: State): Html {
  if (state.status === 'error') return html`<p class="error">${state.error}</p>`;
  const report = state.report;
  if (state.status === 'waiting' || report === null) {
    return html`<p class="muted">Waiting for the report.</p>`;
  }
  if (report.paths.length === 0) {
    return html`<p>No not-found paths from ${report.from} to ${report.to}.</p>`;
  }
  const rows = report.paths.map(
    (row) => html`<tr>
      <td>${row.domain}</td>
      <td>${row.path}</td>
      <td>${row.hits}</td>
      <td>${row.lastSeen}</td>
      <td>${row.lastReferrerHost ?? '—'}</td>
      <td>${actionCell(state, row)}</td>
    </tr>`,
  );
  return html`<h1>Not-found paths, ${report.from} to ${report.to}</h1>
    <table>
      <thead><tr><th>Domain</th><th>Path</th><th>Hits</th><th>Last seen</th><th>Referrer</th><th><span class="muted">Action</span></th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
}

export const notFoundView: ViewSpec<State> = {
  initial: initialState,
  render,
  toolResult: withToolResult,
  actions: {
    // one form at a time, and none while a create is in flight
    start: ({ state, element, set }) => {
      const key = element.dataset.key;
      if (key === undefined || state.creating?.saving === true) return;
      set({ ...state, creating: { key, destination: '', error: null, saving: false } });
    },
    cancel: ({ state, set }) => set({ ...state, creating: null }),
    create: async (ctx) => {
      const creating = ctx.state.creating;
      const row = creating ? findRow(ctx.state, creating.key) : undefined;
      const slug = row ? slugOf(row.path) : null;
      if (creating === null || creating.saving || row === undefined || slug === null) return;
      const destination = (ctx.form.destination ?? '').trim();
      if (destination === '') {
        ctx.set({
          ...ctx.state,
          creating: { ...creating, destination, error: 'Enter the destination URL.' },
        });
        return;
      }
      ctx.set({ ...ctx.state, creating: { ...creating, destination, error: null, saving: true } });
      // slug exactly as the path has it: slugs are case-sensitive
      const outcome = await ctx.bridge.callTool('create_link', {
        domain: row.domain,
        slug,
        destination,
      });
      const now = ctx.state;
      // a new report arrived while the call was in flight
      if (now.creating?.key !== creating.key) return;
      const shortUrl = outcome.ok ? createdShortUrl(outcome.data) : null;
      if (shortUrl !== null) {
        ctx.set({ ...now, creating: null, created: { ...now.created, [creating.key]: shortUrl } });
        return;
      }
      const error = outcome.ok ? UNEXPECTED_RESULT : outcome.message;
      ctx.set({ ...now, creating: { key: creating.key, destination, error, saving: false } });
    },
  },
};
