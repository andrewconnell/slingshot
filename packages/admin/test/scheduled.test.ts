import { createExecutionContext, createScheduledController, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import { analyticsSqlUrl } from '../src/rollup/analytics';
import { clicksSql } from '../src/rollup/queries';
import { CRON_HEALTH, CRON_NIGHTLY } from '../src/jobs/scheduled';
import { createDomainViaApi, createLinkViaApi, newAccount } from './helpers/api';
import { TEST_ACCOUNT_ID, mockAnalytics } from './helpers/analytics';
import { captureLogs, mockFetch } from './helpers/fetch-mock';

const HEALTH_AT = '2026-12-14T03:15:00.000Z';
const NIGHTLY_AT = '2026-12-14T02:30:00.000Z';

// The tests share D1 within this file and the jobs scan every account,
// so each test starts with every existing link just checked: only the
// links a test makes are due.
beforeEach(async () => {
  await env.DB.prepare('UPDATE link SET health_checked_at = ?').bind(HEALTH_AT).run();
});

afterEach(() => vi.restoreAllMocks());

async function run(cron: string, at: string): Promise<void> {
  const ctx = createExecutionContext();
  const done = worker.scheduled!(
    createScheduledController({ cron, scheduledTime: new Date(at) }),
    env,
  );
  try {
    await done;
  } finally {
    await waitOnExecutionContext(ctx);
  }
}

async function expiredPlan(): Promise<string> {
  const { accountId } = await newAccount();
  const id = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO bulk_plan (id, account_id, operation_json, filter_json, items_json,
       digest, created_at, expires_at)
     VALUES (?, ?, '{}', '{}', '[]', 'd', '2026-12-13T00:00:00.000Z', '2026-12-13T00:15:00.000Z')`,
  )
    .bind(id, accountId)
    .run();
  return id;
}

async function planExists(id: string): Promise<boolean> {
  return (await env.DB.prepare('SELECT 1 AS x FROM bulk_plan WHERE id = ?').bind(id).first()) !== null;
}

describe('scheduled', () => {
  it('checks link health on the hourly cron and never calls Analytics Engine', async () => {
    const logs = captureLogs();
    const { token } = await newAccount();
    const host = await createDomainViaApi(token);
    await createLinkViaApi(token, {
      domain: host,
      destination: 'https://dest.example.com/page',
      openGraph: 'skip',
    });
    const { calls } = mockFetch({
      'GET https://dest.example.com/page': () => new Response('', { status: 200 }),
    });

    await run(CRON_HEALTH, HEALTH_AT);

    expect(calls.map((c) => c.url)).toEqual(['https://dest.example.com/page']);
    expect(logs.text()).toContain('slingshot: health check done');
  });

  it('rolls up three days and prunes plans on the nightly cron, with no destination fetch', async () => {
    const planId = await expiredPlan();
    const { queries, calls } = mockAnalytics(() => []);

    await run(CRON_NIGHTLY, NIGHTLY_AT);

    expect(queries).toHaveLength(21);
    for (const day of ['2026-12-11', '2026-12-12', '2026-12-13']) {
      expect(queries.filter((q) => q === clicksSql(day))).toHaveLength(1);
    }
    expect(queries.filter((q) => q === clicksSql('2026-12-14'))).toHaveLength(0);
    expect(new Set(calls.map((c) => c.url))).toEqual(new Set([analyticsSqlUrl(TEST_ACCOUNT_ID)]));
    expect(await planExists(planId)).toBe(false);
  });

  it('still prunes when the roll-up fails, then rejects without leaking', async () => {
    const logs = captureLogs();
    const planId = await expiredPlan();
    mockAnalytics(() => new Response('denied', { status: 403 }));

    const error = await run(CRON_NIGHTLY, NIGHTLY_AT).then(
      () => undefined,
      (e: unknown) => e as Error,
    );

    expect(error?.message).toBe('slingshot: scheduled job failed');
    expect(await planExists(planId)).toBe(false);
    const text = logs.text();
    expect(text).toContain('slingshot: job failed');
    expect(text).toContain('"job":"rollup"');
    expect(text).not.toContain('test-analytics-token');
    expect(text).not.toContain(TEST_ACCOUNT_ID);
    expect(text).not.toContain('SELECT');
    expect(text).not.toContain('https://');
  });

  it.each([['0 0 * * *'], ['constructor'], ['toString'], ['__proto__']])(
    'logs the unknown cron %j and rejects with the fixed message',
    async (cron) => {
      const logs = captureLogs();
      await expect(run(cron, NIGHTLY_AT)).rejects.toThrow(
        new Error('slingshot: scheduled job failed'),
      );
      expect(logs.text()).toContain('slingshot: unknown cron');
    },
  );
});
