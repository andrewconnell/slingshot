import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { EXIT, UsageError, parseOptions, plural } from '../config.ts';
import type { Deps } from '../deps.ts';
import { HttpError } from '../http.ts';
import { ApiError, slingshotFromEnv } from '../slingshot/client.ts';
import type { BulkResultView, CsvPlanView } from '../slingshot/types.ts';

// The most characters the API reads in one dry run (1 MiB of text).
const CSV_MAX_CHARS = 1048576;

const USAGE_LINE = 'Usage: slingshot csv export|dry-run|confirm';

const MAYBE_APPLIED =
  'Some rows may have been applied. Run slingshot csv dry-run on the same file again to see what is left.';

const EMPTY_SLUG_WARNING =
  'Rows that create a link with an empty slug are not protected from a second create: remove them from the CSV before you confirm a new plan.';

// Characters that could break a line of output or move the cursor:
// C0 and C1 controls (CR, LF, tab, escape), DEL and the Unicode line
// and paragraph separators.
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const UNSAFE_AFTER_JSON = /[\u007f-\u009f\u2028\u2029]/g;

/**
 * A value on one line. A value with any unsafe character is printed as
 * a JSON string, with the characters JSON leaves as they are escaped
 * too, so a multi-line cell cannot break or fake a line of the plan. A
 * value that starts with a quote is quoted as well, so it cannot pass
 * for an escaped one.
 */
function oneLine(value: string): string {
  if (!UNSAFE.test(value) && !value.startsWith('"')) return value;
  return JSON.stringify(value).replace(
    UNSAFE_AFTER_JSON,
    (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

function cell(value: string | null): string {
  return value === null ? '(empty)' : oneLine(value);
}

/**
 * The plan in row order: one line per changed field, one per field of a
 * new link (its domain, and its slug when it has a short URL, are in
 * the link's name), and one per error.
 */
function planLines(plan: CsvPlanView): string[] {
  const rows: { row: number; line: string }[] = [];
  for (const c of plan.changes) {
    rows.push({
      row: c.row,
      line: `Row ${c.row}  ${c.shortUrl}  ${c.field}: ${cell(c.before)} -> ${cell(c.after)}`,
    });
  }
  for (const c of plan.creates) {
    const target = `Row ${c.row}  new  ${c.shortUrl ?? `random slug on ${c.domain}`}`;
    const shown = c.fields.filter(
      (f) => f.field !== 'domain' && !(f.field === 'slug' && c.shortUrl !== null),
    );
    if (shown.length === 0) rows.push({ row: c.row, line: target });
    for (const f of shown) {
      rows.push({ row: c.row, line: `${target}  ${f.field}: ${oneLine(f.value)}` });
    }
  }
  for (const e of plan.errors) {
    const column = e.column === null ? '' : ` (${oneLine(e.column)})`;
    rows.push({
      row: e.row,
      line: `Row ${e.row}  error  ${e.code}${column}: ${oneLine(e.message)}`,
    });
  }
  // a stable sort keeps a row's own lines in the order they came
  return rows.sort((a, b) => a.row - b.row).map((r) => r.line);
}

function dryRunSummary(plan: CsvPlanView): string {
  const links = new Set(plan.changes.map((c) => c.linkId)).size;
  const c = plan.changes.length;
  const n = plan.creates.length;
  const e = plan.errors.length;
  return (
    `Dry run: ${c} ${plural(c, 'change', 'changes')} on ` +
    `${links} ${plural(links, 'link', 'links')}, ` +
    `${n} new ${plural(n, 'link', 'links')}, ` +
    `${e} ${plural(e, 'error', 'errors')}, ` +
    `${plan.unchanged} unchanged. Nothing was written.`
  );
}

async function exportCommand(args: string[], deps: Deps): Promise<number> {
  const { values } = parseOptions(args, {
    out: { type: 'string' },
    domain: { type: 'string' },
    tag: { type: 'string' },
    q: { type: 'string' },
    'api-url': { type: 'string' },
  });
  if (values.out === undefined) {
    throw new UsageError('csv export needs --out <file>.');
  }
  const client = slingshotFromEnv(deps, values['api-url']);
  const text = await client.exportCsv({
    domain: values.domain,
    tag: values.tag,
    q: values.q,
  });
  await writeFile(resolve(deps.cwd, values.out), text, 'utf8');
  deps.out(`Wrote ${values.out} (${Buffer.byteLength(text, 'utf8')} bytes).`);
  return EXIT.ok;
}

async function dryRunCommand(args: string[], deps: Deps): Promise<number> {
  const { values, positionals } = parseOptions(
    args,
    { 'api-url': { type: 'string' } },
    true,
  );
  const [file, ...extra] = positionals;
  if (file === undefined || extra.length > 0) {
    throw new UsageError('Usage: slingshot csv dry-run <file>');
  }
  let csv: string;
  try {
    csv = await readFile(resolve(deps.cwd, file), 'utf8');
  } catch {
    throw new UsageError(`Cannot read ${file}.`);
  }
  if (csv.length > CSV_MAX_CHARS) {
    throw new UsageError(
      `${file} is larger than ${CSV_MAX_CHARS} characters, the most one dry run reads. Split it into smaller files.`,
    );
  }
  const client = slingshotFromEnv(deps, values['api-url']);
  const plan = await client.csvDryRun(csv);
  for (const line of planLines(plan)) deps.out(line);
  deps.out(dryRunSummary(plan));
  if (plan.changes.length + plan.creates.length > 0) {
    deps.out(`To apply: slingshot csv confirm ${plan.planId} ${plan.digest}`);
    deps.out(`The plan expires at ${plan.expiresAt}.`);
  }
  return plan.errors.length > 0 ? EXIT.problems : EXIT.ok;
}

function rowPrefix(row: number | null): string {
  return row === null ? '' : `Row ${row} `;
}

function confirmLines(result: BulkResultView): string[] {
  const lines: string[] = [];
  for (const a of result.applied) {
    lines.push(`Applied: ${rowPrefix(a.row)}${a.shortUrl}`);
  }
  for (const r of result.refused) {
    lines.push(
      `Refused: ${rowPrefix(r.row)}${r.shortUrl ?? '(new link)'} ${r.code}: ${r.message}`,
    );
  }
  lines.push(`Applied ${result.applied.length}, refused ${result.refused.length}.`);
  return lines;
}

async function confirmCommand(args: string[], deps: Deps): Promise<number> {
  const { values, positionals } = parseOptions(
    args,
    { 'api-url': { type: 'string' } },
    true,
  );
  const [planId, digest, ...extra] = positionals;
  if (planId === undefined || digest === undefined || extra.length > 0) {
    throw new UsageError('Usage: slingshot csv confirm <planId> <digest>');
  }
  const client = slingshotFromEnv(deps, values['api-url']);
  let result: BulkResultView;
  try {
    result = await client.confirmPlan(planId, digest);
  } catch (error) {
    // A refusal of the whole request (4xx) applied nothing. A 5xx, an
    // answer that is not JSON, or no answer at all (a network error or
    // the 180 s timeout, status 0) may come after some rows applied.
    if (
      !(error instanceof HttpError) ||
      (error instanceof ApiError && error.status < 500)
    ) {
      throw error;
    }
    deps.err(error.message);
    deps.err(MAYBE_APPLIED);
    deps.err(EMPTY_SLUG_WARNING);
    return EXIT.problems;
  }
  for (const line of confirmLines(result)) deps.out(line);
  return result.refused.length > 0 ? EXIT.problems : EXIT.ok;
}

export async function csv(args: string[], deps: Deps): Promise<number> {
  const [sub, ...rest] = args;
  const run =
    sub === 'export'
      ? exportCommand
      : sub === 'dry-run'
        ? dryRunCommand
        : sub === 'confirm'
          ? confirmCommand
          : undefined;
  if (run === undefined) throw new UsageError(USAGE_LINE);
  try {
    return await run(rest, deps);
  } catch (error) {
    if (error instanceof ApiError) {
      deps.err(error.message);
      return EXIT.problems;
    }
    throw error;
  }
}
