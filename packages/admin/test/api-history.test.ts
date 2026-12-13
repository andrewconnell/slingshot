import { env, exports } from 'cloudflare:workers';
import { kvLinkKey } from '@andrewconnell/slingshot-core';
import { describe, expect, it } from 'vitest';
import {
  callApi,
  createDomainViaApi,
  createLinkViaApi,
  newAccount,
  racingDb,
} from './helpers/api';
import { captureLogs } from './helpers/fetch-mock';
import { ORIGIN } from './helpers/oauth';

const BODY = {
  source: 'shortio',
  daily: [
    { date: '2024-01-02', clicks: 3 },
    { date: '2024-01-03', clicks: 5 },
  ],
  breakdowns: [
    { dimension: 'country', value: 'US', clicks: 6 },
    { dimension: 'browser', value: 'Chrome', clicks: 8 },
  ],
};

// An account with a domain and an imported link on it.
async function setup(
  extra: Record<string, unknown> = {},
  // reason: tests read arbitrary JSON
): Promise<{ token: string; host: string; link: any }> {
  const { token } = await newAccount();
  const host = await createDomainViaApi(token);
  const link = await createLinkViaApi(token, {
    domain: host,
    destination: 'https://www.example.com/post',
    source: 'shortio-import',
    shortioId: `lnk_${crypto.randomUUID()}`,
    createdAt: '2021-01-01T00:00:00Z',
    openGraph: 'skip',
    ...extra,
  });
  return { token, host, link };
}

async function dailyRows(linkId: string, source: string) {
  const { results } = await env.DB.prepare(
    'SELECT date, clicks FROM click_daily WHERE link_id = ? AND source = ? ORDER BY date',
  )
    .bind(linkId, source)
    .all<{ date: string; clicks: number }>();
  return results;
}

async function breakdownRows(linkId: string, source: string) {
  const { results } = await env.DB.prepare(
    `SELECT period, dimension, value, clicks FROM click_breakdown
     WHERE link_id = ? AND source = ? ORDER BY dimension, value`,
  )
    .bind(linkId, source)
    .all<{ period: string; dimension: string; value: string; clicks: number }>();
  return results;
}

async function totalRows(linkId: string): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM click_daily WHERE link_id = ?1)
          + (SELECT COUNT(*) FROM click_breakdown WHERE link_id = ?1) AS n`,
  )
    .bind(linkId)
    .first<{ n: number }>();
  return row!.n;
}

describe('PUT /api/links/{id}/history', () => {
  it('writes the daily counts and the breakdowns', async () => {
    const { token, link } = await setup();
    const res = await callApi(token, 'PUT', `/links/${link.id}/history`, BODY);
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.body).toEqual({ linkId: link.id, days: 2, clicks: 8, breakdowns: 2 });
    expect(await dailyRows(link.id, 'shortio')).toEqual([
      { date: '2024-01-02', clicks: 3 },
      { date: '2024-01-03', clicks: 5 },
    ]);
    expect(await breakdownRows(link.id, 'shortio')).toEqual([
      { period: 'all', dimension: 'browser', value: 'Chrome', clicks: 8 },
      { period: 'all', dimension: 'country', value: 'US', clicks: 6 },
    ]);
  });

  it('replaces earlier short.io rows and leaves edge rows alone', async () => {
    const { token, link } = await setup();
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO click_daily (link_id, date, source, clicks) VALUES (?, '2024-01-03', 'edge', 9)",
      ).bind(link.id),
      env.DB.prepare(
        `INSERT INTO click_breakdown (link_id, period, dimension, value, source, clicks)
         VALUES (?, 'all', 'country', 'US', 'edge', 4)`,
      ).bind(link.id),
    ]);
    await callApi(token, 'PUT', `/links/${link.id}/history`, BODY);
    const res = await callApi(token, 'PUT', `/links/${link.id}/history`, {
      source: 'shortio',
      daily: [{ date: '2024-01-03', clicks: 7 }],
      breakdowns: [],
    });
    expect(res.status).toBe(200);
    expect(await dailyRows(link.id, 'shortio')).toEqual([{ date: '2024-01-03', clicks: 7 }]);
    expect(await breakdownRows(link.id, 'shortio')).toEqual([]);
    expect(await dailyRows(link.id, 'edge')).toEqual([{ date: '2024-01-03', clicks: 9 }]);
    expect(await breakdownRows(link.id, 'edge')).toEqual([
      { period: 'all', dimension: 'country', value: 'US', clicks: 4 },
    ]);
  });

  it('accepts empty arrays and removes earlier short.io rows', async () => {
    const { token, link } = await setup();
    await callApi(token, 'PUT', `/links/${link.id}/history`, BODY);
    const res = await callApi(token, 'PUT', `/links/${link.id}/history`, {
      source: 'shortio',
      daily: [],
      breakdowns: [],
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ linkId: link.id, days: 0, clicks: 0, breakdowns: 0 });
    expect(await totalRows(link.id)).toBe(0);
  });

  it('keeps the daily rows and replaces the breakdowns when daily is absent', async () => {
    const { token, link } = await setup();
    await callApi(token, 'PUT', `/links/${link.id}/history`, BODY);
    const res = await callApi(token, 'PUT', `/links/${link.id}/history`, {
      source: 'shortio',
      breakdowns: [{ dimension: 'os', value: 'Linux', clicks: 2 }],
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ linkId: link.id, days: 0, clicks: 0, breakdowns: 1 });
    expect(await dailyRows(link.id, 'shortio')).toEqual([
      { date: '2024-01-02', clicks: 3 },
      { date: '2024-01-03', clicks: 5 },
    ]);
    expect(await breakdownRows(link.id, 'shortio')).toEqual([
      { period: 'all', dimension: 'os', value: 'Linux', clicks: 2 },
    ]);
  });

  it('documents daily as optional in the OpenAPI document', async () => {
    const res = await exports.default.fetch(`${ORIGIN}/openapi.json`);
    // reason: tests read arbitrary JSON
    const doc: any = await res.json();
    const schema =
      doc.paths['/api/links/{id}/history'].put.requestBody.content['application/json'].schema;
    expect(schema.required).toEqual(['source', 'breakdowns']);
    expect(schema.properties.daily.description).toContain('Leave it out to keep them');
  });

  it('writes no change_log row, touches no KV record and logs no values', async () => {
    const { token, host, link } = await setup();
    const key = kvLinkKey(host, link.slug);
    const before = await env.LINKS.get(key);
    expect(before).not.toBeNull();
    const logCount = async () =>
      (await env.DB.prepare('SELECT COUNT(*) AS n FROM change_log WHERE link_id = ?')
        .bind(link.id)
        .first<{ n: number }>())!.n;
    const logged = await logCount();
    const logs = captureLogs();
    await callApi(token, 'PUT', `/links/${link.id}/history`, BODY);
    await callApi(token, 'PUT', `/links/${link.id}/history`, { ...BODY, breakdowns: [] });
    expect(logs.text()).not.toContain('Chrome');
    expect(await logCount()).toBe(logged);
    expect(await env.LINKS.get(key)).toBe(before);
  });

  it('takes a ten-year series in one call', async () => {
    const { token, link } = await setup();
    const start = Date.UTC(2014, 0, 1);
    const daily = Array.from({ length: 3650 }, (_, i) => ({
      date: new Date(start + i * 86_400_000).toISOString().slice(0, 10),
      clicks: i,
    }));
    const res = await callApi(token, 'PUT', `/links/${link.id}/history`, {
      source: 'shortio',
      daily,
      breakdowns: [],
    });
    expect(res.status).toBe(200);
    expect(res.body.days).toBe(3650);
    expect(await dailyRows(link.id, 'shortio')).toHaveLength(3650);
  });

  it('refuses a link that was not imported', async () => {
    const { token, link } = await setup({
      source: 'created',
      shortioId: undefined,
      createdAt: undefined,
    });
    const res = await callApi(token, 'PUT', `/links/${link.id}/history`, BODY);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('not_imported');
    expect(await totalRows(link.id)).toBe(0);
  });

  it('answers 404 for another account, an unknown id', async () => {
    const mine = await setup();
    const other = await newAccount();
    const foreign = await callApi(other.token, 'PUT', `/links/${mine.link.id}/history`, BODY);
    expect(foreign.status).toBe(404);
    expect(foreign.body.error.code).toBe('not_found');
    const unknown = await callApi(mine.token, 'PUT', `/links/${crypto.randomUUID()}/history`, BODY);
    expect(unknown.status).toBe(404);
    expect(await totalRows(mine.link.id)).toBe(0);
  });

  it('answers 400 for an id that is not a uuid', async () => {
    const { token } = await setup();
    const res = await callApi(token, 'PUT', '/links/not-a-uuid/history', BODY);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('invalid_request');
  });

  it('answers 404 and writes nothing when the link is deleted mid-request', async () => {
    const { token, link } = await setup();
    const res = await callApi(token, 'PUT', `/links/${link.id}/history`, BODY, {
      DB: racingDb((db) =>
        db
          .prepare('DELETE FROM link WHERE id = ?')
          .bind(link.id)
          .run()
          .then(() => undefined),
      ),
    });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('not_found');
    expect(await totalRows(link.id)).toBe(0);
  });

  const invalid: Array<[string, unknown]> = [
    ['an impossible date', { ...BODY, daily: [{ date: '2024-02-30', clicks: 1 }] }],
    ['a month beyond 12', { ...BODY, daily: [{ date: '2024-13-01', clicks: 1 }] }],
    ['a date without zero padding', { ...BODY, daily: [{ date: '2024-1-02', clicks: 1 }] }],
    [
      'a repeated date',
      {
        ...BODY,
        daily: [
          { date: '2024-01-02', clicks: 1 },
          { date: '2024-01-02', clicks: 2 },
        ],
      },
    ],
    ['negative clicks', { ...BODY, daily: [{ date: '2024-01-02', clicks: -1 }] }],
    ['fractional clicks', { ...BODY, daily: [{ date: '2024-01-02', clicks: 1.5 }] }],
    [
      'an unknown dimension',
      { ...BODY, breakdowns: [{ dimension: 'city', value: 'Paris', clicks: 1 }] },
    ],
    [
      'a repeated dimension and value',
      {
        ...BODY,
        breakdowns: [
          { dimension: 'country', value: 'US', clicks: 1 },
          { dimension: 'country', value: 'US', clicks: 2 },
        ],
      },
    ],
    ['source edge', { ...BODY, source: 'edge' }],
    ['an unknown top-level key', { ...BODY, extra: true }],
    [
      'more than 10000 daily entries',
      {
        ...BODY,
        // distinct days, so only the size limit can refuse it
        daily: Array.from({ length: 10_001 }, (_, i) => ({
          date: new Date(Date.UTC(1990, 0, 1) + i * 86_400_000).toISOString().slice(0, 10),
          clicks: 1,
        })),
      },
    ],
    [
      'more than 2000 breakdowns',
      {
        ...BODY,
        breakdowns: Array.from({ length: 2001 }, (_, i) => ({
          dimension: 'referrer_host',
          value: `r${i}.example.com`,
          clicks: 1,
        })),
      },
    ],
    [
      'a breakdown value with a control character',
      { ...BODY, breakdowns: [{ dimension: 'browser', value: 'Chr\u0000ome', clicks: 1 }] },
    ],
    [
      'a breakdown value with a newline',
      { ...BODY, breakdowns: [{ dimension: 'browser', value: 'Chr\nome', clicks: 1 }] },
    ],
    [
      'a breakdown value with a lone high surrogate',
      { ...BODY, breakdowns: [{ dimension: 'browser', value: 'Chr\uD800ome', clicks: 1 }] },
    ],
    [
      'a breakdown value with a lone low surrogate',
      { ...BODY, breakdowns: [{ dimension: 'browser', value: '\uDC00Chrome', clicks: 1 }] },
    ],
    [
      'a breakdown value with DEL',
      { ...BODY, breakdowns: [{ dimension: 'browser', value: 'Chrome\u007f', clicks: 1 }] },
    ],
  ];
  it.each(invalid)('answers 400 for %s and writes nothing', async (_name, body) => {
    const { token, link } = await setup();
    const res = await callApi(token, 'PUT', `/links/${link.id}/history`, body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('invalid_request');
    expect(await totalRows(link.id)).toBe(0);
  });

  it('takes a value with a whole surrogate pair', async () => {
    const { token, link } = await setup();
    const res = await callApi(token, 'PUT', `/links/${link.id}/history`, {
      ...BODY,
      breakdowns: [{ dimension: 'browser', value: 'Chrome \u{1F600}', clicks: 1 }],
    });
    expect(res.status).toBe(200);
    expect(await breakdownRows(link.id, 'shortio')).toEqual([
      { period: 'all', dimension: 'browser', value: 'Chrome \u{1F600}', clicks: 1 },
    ]);
  });

  it('names each repeat in its message', async () => {
    const { token, link } = await setup();
    const dup = await callApi(token, 'PUT', `/links/${link.id}/history`, {
      ...BODY,
      daily: [BODY.daily[0], BODY.daily[0]],
    });
    expect(dup.body.error.message).toBe('Each date may appear once.');
    const pair = await callApi(token, 'PUT', `/links/${link.id}/history`, {
      ...BODY,
      breakdowns: [BODY.breakdowns[0], BODY.breakdowns[0]],
    });
    expect(pair.body.error.message).toBe('Each dimension and value may appear once.');
  });

  it('answers 401 without an authorization header', async () => {
    const { link } = await setup();
    const res = await exports.default.fetch(`${ORIGIN}/api/links/${link.id}/history`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(BODY),
    });
    expect(res.status).toBe(401);
    expect(await totalRows(link.id)).toBe(0);
  });

  it('answers 401 for an unknown token', async () => {
    const { link } = await setup();
    const res = await callApi('slt_nope', 'PUT', `/links/${link.id}/history`, BODY);
    expect(res.status).toBe(401);
  });
});
