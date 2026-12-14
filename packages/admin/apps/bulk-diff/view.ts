// The bulk diff: every change, new link and refused row of a
// bulk_dry_run or csv_dry_run plan, opened by either dry run or by
// bulk_confirm. The view calls no tool when it renders; bulk_confirm
// runs only on the Confirm click, with the plan's planId and digest.
import { type Html, html } from '../shared/html';
import type { ViewSpec } from '../shared/mount';
import {
  type Applied,
  type Change,
  CONFIRM_TIMEOUT_MS,
  confirmCount,
  initialState,
  type Plan,
  type PlanError,
  type Refused,
  type Result,
  type State,
  withConfirmOutcome,
  withToolResult,
} from './model';

function plural(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

function value(text: string | null): string {
  return text === null || text === '' ? '(empty)' : text;
}

// One tbody per link: a heading row with its short URL (and CSV row),
// then a `field: before → after` line per changed field.
function changeGroups(changes: Change[]): Html[] {
  const groups = new Map<string, Change[]>();
  for (const change of changes) {
    const group = groups.get(change.linkId);
    if (group) group.push(change);
    else groups.set(change.linkId, [change]);
  }
  return [...groups.values()].map((group) => {
    const first = group[0] as Change;
    return html`<tbody class="link">
      <tr><th>${first.row === null ? null : html`Row ${first.row}: `}${first.shortUrl}</th></tr>
      ${group.map(
        (change) => html`<tr><td>${change.field}: <span class="diff-before">${value(change.before)}</span> → <span class="diff-after">${value(change.after)}</span></td></tr>`,
      )}
    </tbody>`;
  });
}

function createsTable(plan: Plan): Html | null {
  if (plan.creates.length === 0) return null;
  return html`<h2>New links</h2>
    <table class="creates">
      <thead><tr><th>Row</th><th>Short URL</th><th>Fields</th></tr></thead>
      <tbody>${plan.creates.map(
        (create) => html`<tr>
          <td>${create.row}</td>
          <td>${create.shortUrl ?? html`<span class="muted">random slug</span>`}</td>
          <td>${create.fields.map((f) => html`<div>${f.field}: ${f.value}</div> `)}</td>
        </tr>`,
      )}</tbody>
    </table>`;
}

function refusal(code: string, message: string): Html {
  return html`${message} <span class="muted">(${code})</span>`;
}

// A filter plan names refused links by short URL; a CSV plan by row and
// column.
function errorsTable(plan: Plan): Html | null {
  if (plan.errors.length === 0) return null;
  const csv = plan.kind === 'csv';
  const cells = (error: PlanError): Html =>
    csv
      ? html`<td>${error.row}</td><td>${error.column ?? '—'}</td>`
      : html`<td>${error.shortUrl}</td>`;
  return html`<h2>Refused</h2>
    <table class="errors">
      <thead><tr>${csv ? html`<th>Row</th><th>Column</th>` : html`<th>Short URL</th>`}<th>Refused</th></tr></thead>
      <tbody>${plan.errors.map(
        (error) => html`<tr>${cells(error)}<td>${refusal(error.code, error.message)}</td></tr>`,
      )}</tbody>
    </table>`;
}

function planView(state: State, plan: Plan): Html {
  const links = new Set(plan.changes.map((change) => change.linkId)).size;
  const count = confirmCount(plan);
  let footer: Html;
  if (state.status === 'confirming') {
    footer = html`<p class="muted">Applying…</p>`;
  } else if (state.status === 'error') {
    footer = html`<p class="error">${state.error}</p>`;
  } else {
    // once a confirm was tried, something may have been written
    const written = state.triedPlanId === null ? html`Nothing has been written. ` : null;
    footer = html`${state.error === null ? null : html`<p class="error">${state.error}</p>`}
      <p>${written}The plan expires at ${plan.expiresAt}.</p>
      ${
        count === 0
          ? html`<p class="muted">Nothing to confirm.</p>`
          : html`<button type="button" data-action="confirm">Apply to ${plural(count, 'link')}</button>`
      }`;
  }
  return html`<h1>${plan.kind === 'csv' ? 'CSV bulk change' : 'Bulk change'}</h1>
    <p>${plural(plan.changes.length, 'change')} on ${plural(links, 'link')}, ${plural(plan.creates.length, 'new link')}, ${plural(plan.errors.length, 'error')}, ${plan.unchanged} unchanged.</p>
    ${plan.changes.length > 0 ? html`<h2>Changes</h2><table class="changes">${changeGroups(plan.changes)}</table>` : null}
    ${createsTable(plan)}
    ${errorsTable(plan)}
    ${footer}`;
}

function shortUrlCell(shortUrl: string | null): Html {
  return html`<td>${shortUrl ?? html`<span class="muted">random slug</span>`}</td>`;
}

function rowCell(rows: boolean, row: number | null): Html | null {
  return rows ? html`<td>${row}</td>` : null;
}

function appliedTable(applied: Applied[]): Html | null {
  if (applied.length === 0) return null;
  const rows = applied.some((a) => a.row !== null);
  return html`<h2>Applied</h2>
    <table class="applied">
      <thead><tr>${rows ? html`<th>Row</th>` : null}<th>Short URL</th></tr></thead>
      <tbody>${applied.map(
        (a) => html`<tr>${rowCell(rows, a.row)}${shortUrlCell(a.shortUrl)}</tr>`,
      )}</tbody>
    </table>`;
}

function refusedTable(refused: Refused[]): Html | null {
  if (refused.length === 0) return null;
  const rows = refused.some((r) => r.row !== null);
  return html`<h2>Refused</h2>
    <table class="refused">
      <thead><tr>${rows ? html`<th>Row</th>` : null}<th>Short URL</th><th>Refused</th></tr></thead>
      <tbody>${refused.map(
        (r) => html`<tr>${rowCell(rows, r.row)}${shortUrlCell(r.shortUrl)}<td>${refusal(r.code, r.message)}</td></tr>`,
      )}</tbody>
    </table>`;
}

function resultView(result: Result): Html {
  // confirmed, not applied: every row may have been refused
  return html`<h1>Bulk change confirmed</h1>
    <p>Applied ${result.applied.length}, refused ${result.refused.length}.</p>
    ${appliedTable(result.applied)}
    ${refusedTable(result.refused)}`;
}

export function render(state: State): Html {
  // a result exists only once a confirm is done
  if (state.result !== null) return resultView(state.result);
  if (state.plan !== null) return planView(state, state.plan);
  if (state.status === 'error') return html`<p class="error">${state.error}</p>`;
  return html`<p class="muted">Waiting for the dry run.</p>`;
}

export const bulkDiffView: ViewSpec<State> = {
  initial: initialState,
  render,
  toolResult: withToolResult,
  actions: {
    // once per plan: the button is gone while the confirm runs
    confirm: async (ctx) => {
      const { status, plan } = ctx.state;
      if (status !== 'plan' || plan === null || confirmCount(plan) === 0) return;
      ctx.set({ ...ctx.state, status: 'confirming', error: null, triedPlanId: plan.planId });
      const outcome = await ctx.bridge.callTool(
        'bulk_confirm',
        { planId: plan.planId, digest: plan.digest },
        CONFIRM_TIMEOUT_MS,
      );
      ctx.set(withConfirmOutcome(ctx.state, outcome));
    },
  },
};
