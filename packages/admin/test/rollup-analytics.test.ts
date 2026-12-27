import { describe, it, expect } from 'vitest';
import {
  AnalyticsError,
  analyticsSqlUrl,
  datasetExists,
  queryAnalytics,
} from '../src/rollup/analytics';
import { captureLogs, mockFetch } from './helpers/fetch-mock';
import { TEST_ACCOUNT_ID, mockAnalytics } from './helpers/analytics';

const ENV = {
  CLOUDFLARE_ACCOUNT_ID: TEST_ACCOUNT_ID,
  CLOUDFLARE_WORKER_ADMIN_ANALYTICS_TOKEN: 'test-analytics-token',
};
const URL_ = `POST ${analyticsSqlUrl(TEST_ACCOUNT_ID)}`;

async function failure(p: Promise<unknown>): Promise<AnalyticsError> {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(AnalyticsError);
    return err as AnalyticsError;
  }
  throw new Error('expected a rejection');
}

describe('analyticsSqlUrl', () => {
  it('names the account SQL endpoint', () => {
    expect(analyticsSqlUrl(TEST_ACCOUNT_ID)).toBe(
      'https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/analytics_engine/sql',
    );
  });
});

describe('queryAnalytics', () => {
  it('posts the SQL with the token and returns data', async () => {
    const { calls, queries } = mockAnalytics(() => [{ link_id: 'a', clicks: '3' }]);
    const rows = await queryAnalytics(ENV, 'SELECT 1');
    expect(rows).toEqual([{ link_id: 'a', clicks: '3' }]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe('POST');
    expect(calls[0]!.url).toBe(analyticsSqlUrl(TEST_ACCOUNT_ID));
    expect(calls[0]!.headers.get('authorization')).toBe('Bearer test-analytics-token');
    expect(calls[0]!.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(queries).toEqual(['SELECT 1']);
  });

  // A header value loses its trailing whitespace on its own, so the
  // leading space is what shows the token itself is trimmed.
  it('sends the token without surrounding whitespace', async () => {
    const { calls } = mockAnalytics(() => []);
    await queryAnalytics(
      { ...ENV, CLOUDFLARE_WORKER_ADMIN_ANALYTICS_TOKEN: ' test-analytics-token\n' },
      'SELECT 1',
    );
    expect(calls[0]!.headers.get('authorization')).toBe('Bearer test-analytics-token');
  });

  it.each([
    ['empty', ''],
    ['uppercase', 'ABC'],
    ['31 characters', 'a'.repeat(31)],
  ])('refuses an account id that is %s', async (_n, id) => {
    const { calls } = mockFetch({});
    const err = await failure(
      queryAnalytics({ ...ENV, CLOUDFLARE_ACCOUNT_ID: id }, 'SELECT 1'),
    );
    expect(err.code).toBe('not_configured');
    expect(calls).toHaveLength(0);
  });

  it.each([
    ['empty', ''],
    ['blank', '   '],
  ])('refuses a token that is %s', async (_n, token) => {
    const { calls } = mockFetch({});
    const err = await failure(
      queryAnalytics(
        { ...ENV, CLOUDFLARE_WORKER_ADMIN_ANALYTICS_TOKEN: token },
        'SELECT 1',
      ),
    );
    expect(err.code).toBe('not_configured');
    expect(err.status).toBeNull();
    expect(err.message).toBe('Analytics Engine query failed: not_configured');
    expect(calls).toHaveLength(0);
  });

  it('fails on a non-2xx status', async () => {
    mockAnalytics(() => new Response('denied', { status: 403 }));
    const err = await failure(queryAnalytics(ENV, 'SELECT 1'));
    expect(err.code).toBe('status');
    expect(err.status).toBe(403);
    expect(err.message).toBe('Analytics Engine query failed: status 403');
  });

  it('still fails as status when the body cannot be cancelled', async () => {
    const body = new ReadableStream<Uint8Array>({
      cancel() {
        throw new Error('boom');
      },
    });
    mockAnalytics(() => new Response(body, { status: 403 }));
    const err = await failure(queryAnalytics(ENV, 'SELECT 1'));
    expect(err.code).toBe('status');
    expect(err.status).toBe(403);
  });

  it('fails on a non-2xx status with no body', async () => {
    mockAnalytics(() => new Response(null, { status: 500 }));
    const err = await failure(queryAnalytics(ENV, 'SELECT 1'));
    expect(err.status).toBe(500);
  });

  it('fails on a thrown fetch', async () => {
    mockFetch({
      [URL_]: () => {
        throw new Error('boom');
      },
    });
    expect((await failure(queryAnalytics(ENV, 'SELECT 1'))).code).toBe('network');
  });

  it('times out and aborts the request', async () => {
    const { calls } = mockFetch({ [URL_]: () => new Promise<Response>(() => {}) });
    const err = await failure(queryAnalytics(ENV, 'SELECT 1', { timeoutMs: 50 }));
    expect(err.code).toBe('timeout');
    expect(calls[0]!.signal.aborted).toBe(true);
  });

  it.each([
    ['not JSON', '<html>'],
    ['no data', '{}'],
    ['not an object', '[]'],
    ['non-object rows', '{"data":[1]}'],
    ['null row', '{"data":[null]}'],
    ['array row', '{"data":[[]]}'],
    ['data not an array', '{"data":{}}'],
  ])('fails on a malformed body: %s', async (_n, body) => {
    mockAnalytics(() => new Response(body));
    expect((await failure(queryAnalytics(ENV, 'SELECT 1'))).code).toBe('malformed');
  });

  it('returns an empty data array', async () => {
    mockAnalytics(() => []);
    expect(await queryAnalytics(ENV, 'SELECT 1')).toEqual([]);
  });

  it('leaks no secret, account id, SQL or cause into errors or logs', async () => {
    const logs = captureLogs();
    mockAnalytics(() => new Response('denied', { status: 403 }));
    const denied = await failure(queryAnalytics(ENV, 'SELECT secret'));
    mockFetch({
      [URL_]: () => {
        throw new Error(`${analyticsSqlUrl(TEST_ACCOUNT_ID)} Bearer test-analytics-token`);
      },
    });
    const thrown = await failure(queryAnalytics(ENV, 'SELECT secret'));
    for (const err of [denied, thrown]) {
      const seen = `${String(err)}\n${err.stack}`;
      expect(seen).not.toContain('test-analytics-token');
      expect(seen).not.toContain(TEST_ACCOUNT_ID);
      expect(seen).not.toContain('SELECT');
      expect(err.cause).toBeUndefined();
    }
    expect(logs.text()).toBe('');
  });
});

describe('datasetExists', () => {
  it('finds the dataset in SHOW TABLES', async () => {
    const { queries } = mockAnalytics(() => [{ dataset: 'other' }, { dataset: 'slingshot_events' }]);
    expect(await datasetExists(ENV, 'slingshot_events')).toBe(true);
    expect(queries).toEqual(['SHOW TABLES']);
  });

  it('is false before the first write', async () => {
    mockAnalytics(() => []);
    expect(await datasetExists(ENV, 'slingshot_events')).toBe(false);
  });

  it('fails like any query', async () => {
    mockAnalytics(() => new Response('denied', { status: 403 }));
    const err = await failure(datasetExists(ENV, 'slingshot_events'));
    expect(err.code).toBe('status');
    expect(err.status).toBe(403);
  });
});
