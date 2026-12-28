// Guards the Workers' cloudflare.config.ts files by evaluating them:
// - this repo is public, so with no environment set a config holds no
//   account id, domain, route, real id or var value (.claude/rules/WORKERS.md);
// - invocation logs and traces stay off, with and without a logs
//   destination (ADR 0012);
// - cron expressions name their weekdays and match the CRON_* constants
//   that packages/admin/src/jobs/scheduled.ts maps to jobs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig } from '@cloudflare/config';
import { PLACEHOLDER, WORKERS } from './instance-values.mts';

const ROOT = join(import.meta.dirname, '..');
const SCHEDULED_TS = join(ROOT, 'packages/admin/src/jobs/scheduled.ts');
const NAMES = [...new Set(Object.values(WORKERS).flatMap((w) => [...w.required, ...w.optional]))];

interface Binding {
  type: string;
  id?: string;
  value?: string;
}
interface Worker {
  name: string;
  domains?: unknown;
  workersDev?: boolean;
  previewUrls?: boolean;
  triggers?: Array<{ type: string; schedule?: string }>;
  observability: {
    enabled: boolean;
    logs: { enabled: boolean; invocationLogs: boolean; destinations?: string[] };
    traces: { enabled: boolean; destinations?: string[] };
  };
  env: Record<string, Binding>;
}
interface Config {
  settings?: unknown;
  worker: Worker;
}

/** Evaluates a Worker's config with only these instance values set. */
async function load(worker: string, env: Record<string, string> = {}): Promise<Config> {
  const saved = NAMES.map((name) => [name, process.env[name]] as const);
  try {
    for (const name of NAMES) delete process.env[name];
    Object.assign(process.env, env);
    const { config } = await loadConfig(join(ROOT, 'packages', worker, 'cloudflare.config.ts'));
    return config as Config;
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

/** Why a config may not be committed; empty when it may. */
export function committedValues(config: Config): string[] {
  const out: string[] = [];
  // settings holds the account id
  if (config.settings !== undefined) out.push('settings');
  const { worker } = config;
  if (worker.domains !== undefined) out.push('domains');
  for (const t of worker.triggers ?? []) {
    if (t.type !== 'scheduled') out.push(`${t.type} trigger`);
  }
  for (const [name, b] of Object.entries(worker.env)) {
    if ((b.type === 'd1' || b.type === 'kv') && b.id !== PLACEHOLDER) out.push(name);
    if (b.type === 'text' && b.value !== '') out.push(name);
  }
  if (worker.observability.logs.destinations !== undefined) out.push('destinations');
  return out;
}

const WEEKDAY = /^(SUN|MON|TUE|WED|THU|FRI|SAT)([,-](SUN|MON|TUE|WED|THU|FRI|SAT))*$/;

/** Why an expression is not allowed, or undefined when it is. */
export function cronProblem(expression: string): string | undefined {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) return `"${expression}" has ${fields.length} fields, expected 5`;
  const weekday = fields[4] as string;
  if (weekday !== '*' && !WEEKDAY.test(weekday)) {
    return `"${expression}" must name weekdays (SUN to SAT) or use *`;
  }
  return undefined;
}

const crons = (config: Config): string[] =>
  (config.worker.triggers ?? []).flatMap((t) => (t.schedule === undefined ? [] : [t.schedule])).sort();

const sourceCrons = (): string[] =>
  [...readFileSync(SCHEDULED_TS, 'utf8').matchAll(/^export const CRON_\w+ = '([^']*)';/gm)]
    .map((m) => m[1] as string)
    .sort();

const VALUES: Record<string, string> = {
  CLOUDFLARE_D1_DATABASE_ID: '2f6c0b1e-1234-4abc-8def-0123456789ab',
  CLOUDFLARE_KV_LINKS_NAMESPACE_ID: '0123456789abcdef0123456789abcdef',
  CLOUDFLARE_KV_OAUTH_NAMESPACE_ID: 'fedcba9876543210fedcba9876543210',
  CLOUDFLARE_OBSERVABILITY_LOGS_DESTINATION: 'azure-logs',
  CLOUDFLARE_ACCOUNT_ID: '00112233445566778899aabbccddeeff',
  CLOUDFLARE_WORKER_ADMIN_HOSTNAME: 'links.example.com',
  CLOUDFLARE_WORKER_REDIRECT_VERIFY_HOSTNAME: 'verify.example.com',
  OAUTH_GITHUB_CLIENT_ID: 'github-client',
  OAUTH_MICROSOFT_CLIENT_ID: 'microsoft-client',
};

test('no tracked file configures a Worker outside cloudflare.config.ts', () => {
  const files = execFileSync('git', ['-C', ROOT, 'ls-files', '--', 'packages/*/wrangler.*', 'packages/*/cloudflare.config.*'], { encoding: 'utf8' });
  assert.deepEqual(
    files.split('\n').filter((f) => f !== ''),
    Object.keys(WORKERS).map((w) => `packages/${w}/cloudflare.config.ts`),
  );
});

for (const [worker, { required, optional }] of Object.entries(WORKERS)) {
  test(`${worker}: holds no instance value`, async () => {
    assert.deepEqual(committedValues(await load(worker)), []);
  });

  test(`${worker}: takes every listed value from the environment`, async () => {
    const config = await load(worker, VALUES);
    assert.deepEqual(config.worker.observability.logs.destinations, ['azure-logs']);
    const used = Object.values(config.worker.env).flatMap((b) => b.id ?? b.value ?? []);
    const listed = [...required, ...optional].filter((n) => n !== 'CLOUDFLARE_OBSERVABILITY_LOGS_DESTINATION');
    assert.deepEqual(used.sort(), listed.map((n) => VALUES[n]).sort());
  });

  test(`${worker}: invocation logs, traces and public URLs stay off`, async () => {
    for (const env of [{}, VALUES]) {
      const { worker: w } = await load(worker, env);
      assert.equal(w.observability.enabled, true);
      assert.equal(w.observability.logs.enabled, true);
      assert.equal(w.observability.logs.invocationLogs, false);
      assert.deepEqual(w.observability.traces, { enabled: false });
      assert.equal(w.workersDev, false);
      assert.equal(w.previewUrls, false);
    }
  });

  test(`${worker}: every cron expression has 5 fields and named weekdays`, async () => {
    for (const expression of crons(await load(worker))) {
      assert.equal(cronProblem(expression), undefined);
    }
  });
}

test('the admin crons equal the CRON_* constants, and there is at least one', async () => {
  const admin = crons(await load('admin'));
  assert.notEqual(admin.length, 0);
  assert.deepEqual(admin, sourceCrons());
});

test('self-test: the checks fail on a bad config or expression', async () => {
  const bad: Config = { ...(await load('admin', VALUES)), settings: { accountId: 'x' } };
  bad.worker.domains = ['links.example.com'];
  bad.worker.triggers?.push({ type: 'fetch' });
  assert.deepEqual(committedValues(bad).sort(), [
    'CLOUDFLARE_ACCOUNT_ID',
    'CLOUDFLARE_WORKER_ADMIN_HOSTNAME',
    'DB',
    'LINKS',
    'OAUTH_GITHUB_CLIENT_ID',
    'OAUTH_KV',
    'OAUTH_MICROSOFT_CLIENT_ID',
    'destinations',
    'domains',
    'fetch trigger',
    'settings',
  ]);
  assert.match(cronProblem('15 * * * 1') ?? '', /must name weekdays/);
  assert.match(cronProblem('15 * * *') ?? '', /expected 5/);
  assert.equal(cronProblem('0 3 * * MON-FRI'), undefined);
  assert.equal(cronProblem('0 3 * * SUN,SAT'), undefined);
});
