// Keeps the Workers' cron triggers honest: every expression has five
// fields and names its weekdays (.claude/rules/WORKERS.md), and the
// admin Worker's [triggers] match the CRON_* constants that
// src/jobs/scheduled.ts maps to jobs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');

const WRANGLER_FILES = ['packages/admin/wrangler.toml', 'packages/redirect/wrangler.toml'];
const SCHEDULED_TS = 'packages/admin/src/jobs/scheduled.ts';

const WEEKDAY = /^(SUN|MON|TUE|WED|THU|FRI|SAT)([,-](SUN|MON|TUE|WED|THU|FRI|SAT))*$/;

// The expressions of every `crons = [...]` line (none is fine).
export function tomlCrons(toml: string): string[] {
  const out: string[] = [];
  for (const line of toml.split('\n')) {
    const match = /^\s*crons\s*=\s*\[(.*)\]\s*$/.exec(line);
    if (match !== null) {
      out.push(...[...match[1]!.matchAll(/"([^"]*)"/g)].map((m) => m[1]!));
    }
  }
  return out;
}

// The values of the `CRON_* = '...'` constants.
export function sourceCrons(source: string): string[] {
  return [...source.matchAll(/^export const CRON_\w+ = '([^']*)';/gm)].map((m) => m[1]!);
}

// Why an expression is not allowed, or undefined when it is.
export function cronProblem(expression: string): string | undefined {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) {
    return `"${expression}" has ${fields.length} fields, expected 5`;
  }
  const weekday = fields[4]!;
  if (weekday !== '*' && !WEEKDAY.test(weekday)) {
    return `"${expression}" must name weekdays (SUN to SAT) or use *`;
  }
  return undefined;
}

export function setProblem(toml: string, source: string): string | undefined {
  const a = [...new Set(tomlCrons(toml))].sort();
  const b = [...new Set(sourceCrons(source))].sort();
  return JSON.stringify(a) === JSON.stringify(b)
    ? undefined
    : `wrangler.toml crons ${JSON.stringify(a)} differ from CRON_* constants ${JSON.stringify(b)}`;
}

for (const file of WRANGLER_FILES) {
  test(`${file}: every cron expression has 5 fields and named weekdays`, () => {
    for (const expression of tomlCrons(read(file))) {
      assert.equal(cronProblem(expression), undefined);
    }
  });
}

test('the admin crons equal the CRON_* constants, and there is at least one', () => {
  const toml = read('packages/admin/wrangler.toml');
  assert.notEqual(tomlCrons(toml).length, 0);
  assert.equal(setProblem(toml, read(SCHEDULED_TS)), undefined);
});

test('self-test: the checks fail on a bad expression or a mismatch', () => {
  const toml = read('packages/admin/wrangler.toml');
  const source = read(SCHEDULED_TS);

  assert.match(cronProblem('15 * * * 1')!, /must name weekdays/);
  assert.match(cronProblem('15 * * *')!, /expected 5/);
  assert.equal(cronProblem('0 3 * * MON-FRI'), undefined);
  assert.equal(cronProblem('0 3 * * SUN,SAT'), undefined);

  const numeric = toml.replace('"15 * * * *"', '"15 * * * 1"');
  assert.notEqual(numeric, toml);
  assert.ok(tomlCrons(numeric).some((e) => cronProblem(e) !== undefined));

  const missingConstant = source.replace(/^export const CRON_NIGHTLY.*$/m, '');
  assert.notEqual(missingConstant, source);
  assert.match(setProblem(toml, missingConstant)!, /differ/);

  const extraCron = toml.replace('"30 2 * * *"', '"30 2 * * *", "0 4 * * *"');
  assert.notEqual(extraCron, toml);
  assert.match(setProblem(extraCron, source)!, /differ/);
});
