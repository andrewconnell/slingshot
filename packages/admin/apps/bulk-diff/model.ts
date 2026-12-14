// The bulk diff view's data: a bulk_dry_run or csv_dry_run plan,
// normalized to one shape, the bulk_confirm result, and the state of
// the Confirm button. Short URLs, values and messages come from links
// and CSV text anyone may have edited, so they are only ever text.
import type { ToolOutcome } from '../shared/bridge';
import { arr, isObj, num, str, strOrNull } from '../shared/narrow';

export const UNEXPECTED_RESULT = 'The tool returned an unexpected result.';

// A confirm applies up to 100 items, and each may fetch OpenGraph for
// up to 5 s, so it can take about two minutes (plan P8).
export const CONFIRM_TIMEOUT_MS = 180000;

// A CSV row without an id or a slug creates a link with a random slug,
// and nothing stops a second plan from creating it again.
const EMPTY_SLUG_WARNING =
  'CSV rows that create a link with an empty slug are not protected from a second create: remove them from the CSV before you confirm a new plan.';

export const CONFIRM_TIMEOUT_MESSAGE = `The confirm did not answer in time, and some changes may have been applied. Run the dry run again to check. ${EMPTY_SLUG_WARNING}`;

// A confirm that failed after it may have written: the server fault
// leaves the rows before it applied and the plan claimed.
export const CONFIRM_FAILED_MESSAGE = `The confirm failed, and some changes may have been applied. Run the dry run again to check. ${EMPTY_SLUG_WARNING}`;

// Confirm errors after which the plan can never be confirmed: it was
// confirmed already, expired, is gone, or does not match its digest.
const FINAL_CODES = new Set(['plan_applied', 'plan_expired', 'not_found', 'digest_mismatch']);

// Confirm errors after which some changes may have been applied.
const MAYBE_APPLIED_CODES = new Set(['internal_error', 'rpc_error']);

const FILTER_KINDS = new Set(['addTag', 'removeTag', 'moveDomain', 'setExpiry']);

export interface Change {
  /** The CSV row; null for a filter plan. */
  row: number | null;
  linkId: string;
  shortUrl: string;
  field: string;
  /** Tag lists joined with ', '; null is an empty value. */
  before: string | null;
  after: string | null;
}

export interface Create {
  row: number;
  /** null when the slug is random, picked at confirm. */
  shortUrl: string | null;
  fields: Array<{ field: string; value: string }>;
}

export interface PlanError {
  row: number | null;
  shortUrl: string | null;
  column: string | null;
  code: string;
  message: string;
}

export interface Plan {
  planId: string;
  digest: string;
  expiresAt: string;
  kind: 'filter' | 'csv';
  changes: Change[];
  creates: Create[];
  errors: PlanError[];
  unchanged: number;
}

export interface Applied {
  row: number | null;
  linkId: string;
  shortUrl: string;
}

export interface Refused {
  row: number | null;
  linkId: string | null;
  shortUrl: string | null;
  code: string;
  message: string;
}

export interface Result {
  planId: string;
  applied: Applied[];
  refused: Refused[];
}

export interface State {
  status: 'waiting' | 'plan' | 'confirming' | 'done' | 'error';
  plan: Plan | null;
  result: Result | null;
  /** In 'plan', the last confirm's message; in 'error', why nothing can be confirmed. */
  error: string | null;
  /**
   * The plan a confirm was tried for, or whose confirm result is shown;
   * once set, the view never says nothing was written, and the same
   * plan delivered again does not bring the Confirm button back.
   */
  triedPlanId: string | null;
}

export const initialState: State = {
  status: 'waiting',
  plan: null,
  result: null,
  error: null,
  triedPlanId: null,
};

// Every item through `item`; one item that is not an object or that
// `item` refuses makes the whole list null.
function listOf<T>(
  value: unknown[] | null,
  item: (o: Record<string, unknown>) => T | null,
): T[] | null {
  if (value === null) return null;
  const out: T[] = [];
  for (const entry of value) {
    const parsed = isObj(entry) ? item(entry) : null;
    if (parsed === null) return null;
    out.push(parsed);
  }
  return out;
}

// A filter plan's value: a string, null, or a tag list (joined).
function filterValue(value: unknown): string | null | undefined {
  if (typeof value === 'string' || value === null) return value;
  if (Array.isArray(value) && value.every((tag) => typeof tag === 'string')) {
    return value.join(', ');
  }
  return undefined;
}

// The row of a CSV item (required) or of a filter item (always null).
function rowOf(o: Record<string, unknown>, csv: boolean): number | null | undefined {
  if (!csv) return null;
  return num(o, 'row') ?? undefined;
}

function changeOf(o: Record<string, unknown>, csv: boolean): Change | null {
  const row = rowOf(o, csv);
  const linkId = str(o, 'linkId');
  const shortUrl = str(o, 'shortUrl');
  const field = str(o, 'field');
  const before = csv ? strOrNull(o, 'before') : filterValue(o.before);
  const after = csv ? strOrNull(o, 'after') : filterValue(o.after);
  if (
    row === undefined ||
    linkId === null ||
    shortUrl === null ||
    field === null ||
    before === undefined ||
    after === undefined
  ) {
    return null;
  }
  return { row, linkId, shortUrl, field, before, after };
}

function fieldOf(o: Record<string, unknown>): { field: string; value: string } | null {
  const field = str(o, 'field');
  const value = str(o, 'value');
  return field !== null && value !== null ? { field, value } : null;
}

function createOf(o: Record<string, unknown>): Create | null {
  const row = num(o, 'row');
  const shortUrl = strOrNull(o, 'shortUrl');
  const fields = listOf(arr(o, 'fields'), fieldOf);
  if (row === null || shortUrl === undefined || fields === null) return null;
  return { row, shortUrl, fields };
}

// A CSV error names a row and column and has no short URL; a filter
// error names a link by its short URL.
function errorOf(o: Record<string, unknown>, csv: boolean): PlanError | null {
  const row = rowOf(o, csv);
  const shortUrl = csv ? null : str(o, 'shortUrl');
  const column = csv ? strOrNull(o, 'column') : null;
  const code = str(o, 'code');
  const message = str(o, 'message');
  if (
    row === undefined ||
    (!csv && shortUrl === null) ||
    column === undefined ||
    code === null ||
    message === null
  ) {
    return null;
  }
  return { row, shortUrl, column, code, message };
}

/**
 * The plan in a bulk_dry_run (filter) or csv_dry_run (CSV) result,
 * normalized; any malformed part, or another kind of result, makes it
 * null.
 */
export function parsePlan(data: Record<string, unknown>): Plan | null {
  const planId = str(data, 'planId');
  const digest = str(data, 'digest');
  const expiresAt = str(data, 'expiresAt');
  const unchanged = num(data, 'unchanged');
  const operation = data.operation;
  const kind = isObj(operation) ? str(operation, 'kind') : null;
  const csv = kind === 'csv';
  if (
    planId === null ||
    digest === null ||
    expiresAt === null ||
    unchanged === null ||
    (!csv && !FILTER_KINDS.has(kind as string))
  ) {
    return null;
  }
  const changes = listOf(arr(data, 'changes'), (o) => changeOf(o, csv));
  const creates = csv ? listOf(arr(data, 'creates'), createOf) : [];
  const errors = listOf(arr(data, 'errors'), (o) => errorOf(o, csv));
  if (changes === null || creates === null || errors === null) return null;
  const planKind = csv ? 'csv' : 'filter';
  return { planId, digest, expiresAt, kind: planKind, changes, creates, errors, unchanged };
}

// A result row's optional row: absent is null, anything but a number
// is malformed (undefined).
function optionalRow(o: Record<string, unknown>): number | null | undefined {
  if (!('row' in o)) return null;
  return num(o, 'row') ?? undefined;
}

function appliedOf(o: Record<string, unknown>): Applied | null {
  const row = optionalRow(o);
  const linkId = str(o, 'linkId');
  const shortUrl = str(o, 'shortUrl');
  if (row === undefined || linkId === null || shortUrl === null) return null;
  return { row, linkId, shortUrl };
}

function refusedOf(o: Record<string, unknown>): Refused | null {
  const row = optionalRow(o);
  const linkId = strOrNull(o, 'linkId');
  const shortUrl = strOrNull(o, 'shortUrl');
  const code = str(o, 'code');
  const message = str(o, 'message');
  if (
    row === undefined ||
    linkId === undefined ||
    shortUrl === undefined ||
    code === null ||
    message === null
  ) {
    return null;
  }
  return { row, linkId, shortUrl, code, message };
}

/** The result in a bulk_confirm result; any malformed part makes it null. */
export function parseResult(data: Record<string, unknown>): Result | null {
  const planId = str(data, 'planId');
  const applied = listOf(arr(data, 'applied'), appliedOf);
  const refused = listOf(arr(data, 'refused'), refusedOf);
  if (planId === null || applied === null || refused === null) return null;
  return { planId, applied, refused };
}

/**
 * The writes a confirm makes: one per changed link and one per new
 * link, as bulk_confirm counts them.
 */
export function confirmCount(plan: Plan): number {
  return new Set(plan.changes.map((change) => change.linkId)).size + plan.creates.length;
}

/**
 * A result from the host: a plan to show, or a bulk_confirm result
 * opened on its own (done). While the user's confirm is in flight the
 * host's results are ignored, so the confirm's answer is always shown;
 * a plan whose confirm was already tried is ignored too.
 */
export function withToolResult(state: State, outcome: ToolOutcome): State {
  if (state.status === 'confirming') return state;
  if (!outcome.ok) return { ...initialState, status: 'error', error: outcome.message };
  const plan = parsePlan(outcome.data);
  if (plan !== null) {
    if (plan.planId === state.triedPlanId) return state;
    return { ...initialState, status: 'plan', plan };
  }
  const result = parseResult(outcome.data);
  if (result !== null) {
    return { ...initialState, status: 'done', result, triedPlanId: result.planId };
  }
  return { ...initialState, status: 'error', error: UNEXPECTED_RESULT };
}

/**
 * The answer to the user's confirm. An error that leaves the plan
 * confirmable (an invalid request) puts the Confirm button back with
 * the message. A plan that was confirmed, expired, is gone or does not
 * match its digest, a timeout (some changes may have been applied), a
 * failure after which some changes may have been applied, or an
 * unexpected answer ends in 'error', with no button.
 */
export function withConfirmOutcome(state: State, outcome: ToolOutcome): State {
  if (outcome.ok) {
    const result = parseResult(outcome.data);
    if (result === null) return { ...state, status: 'error', error: UNEXPECTED_RESULT };
    return { ...state, status: 'done', result, error: null };
  }
  if (outcome.code === 'timeout') {
    return { ...state, status: 'error', error: CONFIRM_TIMEOUT_MESSAGE };
  }
  if (MAYBE_APPLIED_CODES.has(outcome.code)) {
    return { ...state, status: 'error', error: CONFIRM_FAILED_MESSAGE };
  }
  const status = FINAL_CODES.has(outcome.code) ? 'error' : 'plan';
  return { ...state, status, error: outcome.message };
}
