import { describe, expect, it } from 'vitest';
import { ApiFailure } from '../src/service/errors';
import { resolveRange } from '../src/stats/service';
import { callApi, createDomainViaApi, createLinkViaApi, freshHost, newAccount } from './helpers/api';
import { seedBreakdown, seedDaily } from './helpers/clicks';
import { callTool } from './helpers/mcp';

const NOW = new Date('2026-12-13T05:00:00Z');

function failureOf(work: () => unknown): ApiFailure {
  try {
    work();
  } catch (err) {
    if (err instanceof ApiFailure) {
      return err;
    }
  }
  throw new Error('expected an ApiFailure');
}

// An account with a domain and one link on it.
async function setup(tags: string[] = []) {
  const { token, accountId } = await newAccount();
  const host = await createDomainViaApi(token);
  const link = await createLinkViaApi(token, {
    domain: host,
    destination: 'https://www.example.com/post',
    openGraph: 'skip',
    tags,
  });
  return { token, accountId, host, link };
}

async function linkOn(token: string, host: string, tags: string[] = [], title?: string) {
  return createLinkViaApi(token, {
    domain: host,
    destination: 'https://www.example.com/other',
    openGraph: 'skip',
    tags,
    ...(title === undefined ? {} : { title }),
  });
}

describe('resolveRange', () => {
  it('defaults to the last 30 UTC days', () => {
    expect(resolveRange(NOW)).toEqual({ from: '2026-11-14', to: '2026-12-13' });
  });

  it('defaults from to 30 days before a given to', () => {
    expect(resolveRange(NOW, undefined, '2026-03-31')).toEqual({
      from: '2026-03-02',
      to: '2026-03-31',
    });
  });

  it('refuses a reversed range', () => {
    const err = failureOf(() => resolveRange(NOW, '2026-12-10', '2026-12-01'));
    expect([err.status, err.code, err.message]).toEqual([
      400,
      'invalid_range',
      'from must not be after to.',
    ]);
  });

  it('refuses a range over 3660 days and accepts 3660 and 3652', () => {
    const err = failureOf(() => resolveRange(NOW, '2016-12-01', '2026-12-13'));
    expect([err.code, err.message]).toEqual(['invalid_range', 'A range covers at most 3660 days.']);
    expect(resolveRange(NOW, '2016-12-24', '2026-12-31')).toEqual({
      from: '2016-12-24',
      to: '2026-12-31',
    });
    const over = failureOf(() => resolveRange(NOW, '2016-12-23', '2026-12-31'));
    expect(over.code).toBe('invalid_range');
    expect(resolveRange(NOW, '2017-01-01', '2026-12-31')).toEqual({
      from: '2017-01-01',
      to: '2026-12-31',
    });
  });
});

describe('GET /stats for a link', () => {
  it('sums the range, split by source', async () => {
    const { token, link } = await setup();
    await seedDaily(link.id, [
      ['2026-12-01', 'edge', 3],
      ['2026-11-30', 'shortio', 5],
      ['2026-12-01', 'shortio', 1],
      ['2026-10-01', 'edge', 9],
    ]);
    const res = await callApi(token, 'GET', `/stats?link=${link.id}&from=2026-11-30&to=2026-12-01`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.body.subject).toEqual({ kind: 'link', id: link.id, shortUrl: link.shortUrl });
    expect(res.body.from).toBe('2026-11-30');
    expect(res.body.to).toBe('2026-12-01');
    expect(res.body.totals).toEqual({ clicks: 9, edge: 3, shortio: 6 });
    expect(res.body.daily).toEqual([
      { date: '2026-11-30', edge: 0, shortio: 5 },
      { date: '2026-12-01', edge: 3, shortio: 1 },
    ]);
  });

  it('answers an empty range with zeros and every dimension key', async () => {
    const { token, link } = await setup();
    const res = await callApi(token, 'GET', `/stats?link=${link.id}`);
    expect(res.status).toBe(200);
    expect(res.body.totals).toEqual({ clicks: 0, edge: 0, shortio: 0 });
    expect(res.body.daily).toEqual([]);
    expect(Object.keys(res.body.breakdowns).sort()).toEqual([
      'browser',
      'country',
      'device_class',
      'os',
      'referrer_host',
    ]);
  });

  it('keeps imported breakdowns separate from dated ones, within the range and the link', async () => {
    const { token, host, link } = await setup();
    const sibling = await linkOn(token, host);
    const stranger = await setup();
    await seedBreakdown(link.id, [
      ['all', 'country', 'US', 'shortio', 40],
      ['all', 'country', 'FR', 'edge', 7],
      ['2026-12-01', 'country', 'US', 'edge', 2],
      ['2026-12-01', 'country', 'US', 'shortio', 1],
      ['2026-12-01', 'country', 'DE', 'edge', 1],
      ['2026-12-01', 'country', 'ZZ', 'edge', 0],
      ['2026-11-30', 'country', 'US', 'edge', 50],
    ]);
    await seedBreakdown(sibling.id, [['2026-12-01', 'country', 'US', 'edge', 300]]);
    await seedBreakdown(stranger.link.id, [
      ['2026-12-01', 'country', 'US', 'edge', 4000],
      ['all', 'country', 'US', 'shortio', 5000],
    ]);
    const res = await callApi(
      token,
      'GET',
      `/stats?link=${link.id}&from=2026-12-01&to=2026-12-01`,
    );
    expect(res.body.breakdowns.country).toEqual([
      { value: 'US', clicks: 3 },
      { value: 'DE', clicks: 1 },
    ]);
    expect(res.body.importedBreakdowns.country).toEqual([{ value: 'US', clicks: 40 }]);
    expect(res.body.breakdowns.os).toEqual([]);
  });

  it('leaves out days with no clicks', async () => {
    const { token, link } = await setup();
    await seedDaily(link.id, [
      ['2026-12-01', 'edge', 0],
      ['2026-12-02', 'edge', 2],
    ]);
    const res = await callApi(token, 'GET', `/stats?link=${link.id}&from=2026-12-01&to=2026-12-02`);
    expect(res.body.daily).toEqual([{ date: '2026-12-02', edge: 2, shortio: 0 }]);
  });

  it('keeps the top 20 values of a dimension, ties by value', async () => {
    const { token, link } = await setup();
    const rows: Array<[string, string, string, 'edge', number]> = [];
    for (let i = 0; i < 25; i++) {
      // hosts h00..h24; h00 has 1 click, the rest 2, so h01..h19 tie
      rows.push(['2026-12-01', 'referrer_host', `h${String(i).padStart(2, '0')}`, 'edge', i === 0 ? 1 : 2]);
    }
    rows.push(['2026-12-01', 'referrer_host', 'top', 'edge', 9]);
    rows.push(['2026-12-01', 'os', 'Linux', 'edge', 3], ['2026-12-01', 'os', 'Mac', 'edge', 4]);
    await seedBreakdown(link.id, rows);
    const res = await callApi(
      token,
      'GET',
      `/stats?link=${link.id}&from=2026-12-01&to=2026-12-01`,
    );
    const hosts = res.body.breakdowns.referrer_host;
    expect(hosts).toHaveLength(20);
    expect(hosts[0]).toEqual({ value: 'top', clicks: 9 });
    expect(hosts[1]).toEqual({ value: 'h01', clicks: 2 });
    expect(hosts[19]).toEqual({ value: 'h19', clicks: 2 });
    expect(res.body.breakdowns.os).toEqual([
      { value: 'Mac', clicks: 4 },
      { value: 'Linux', clicks: 3 },
    ]);
  });
});

describe('GET /stats for a tag or a domain', () => {
  it('sums every link of a tag, across domains, and only this account', async () => {
    const { token, host, link } = await setup(['t']);
    const host2 = await createDomainViaApi(token);
    const second = await linkOn(token, host2, ['t']);
    const untagged = await linkOn(token, host);
    const other = await setup(['t']);
    await seedDaily(link.id, [['2026-12-01', 'edge', 2]]);
    await seedDaily(second.id, [['2026-12-01', 'shortio', 3]]);
    await seedDaily(untagged.id, [['2026-12-01', 'edge', 100]]);
    await seedDaily(other.link.id, [['2026-12-01', 'edge', 1000]]);
    await seedBreakdown(link.id, [['2026-12-01', 'country', 'US', 'edge', 2]]);
    await seedBreakdown(second.id, [['2026-12-01', 'country', 'US', 'shortio', 3]]);
    await seedBreakdown(untagged.id, [['2026-12-01', 'country', 'US', 'edge', 100]]);
    await seedBreakdown(other.link.id, [['2026-12-01', 'country', 'US', 'edge', 1000]]);
    const res = await callApi(token, 'GET', '/stats?tag=t&from=2026-12-01&to=2026-12-01');
    expect(res.body.breakdowns.country).toEqual([{ value: 'US', clicks: 5 }]);
    expect(res.status).toBe(200);
    expect(res.body.subject).toEqual({ kind: 'tag', name: 't' });
    expect(res.body.totals).toEqual({ clicks: 5, edge: 2, shortio: 3 });
  });

  it('sums one domain only', async () => {
    const { token, host, link } = await setup();
    const host2 = await createDomainViaApi(token);
    const second = await linkOn(token, host2);
    await seedDaily(link.id, [['2026-12-01', 'edge', 2]]);
    await seedDaily(second.id, [['2026-12-01', 'edge', 7]]);
    await seedBreakdown(link.id, [['2026-12-01', 'browser', 'Chrome', 'edge', 2]]);
    await seedBreakdown(second.id, [['2026-12-01', 'browser', 'Chrome', 'edge', 7]]);
    const res = await callApi(
      token,
      'GET',
      `/stats?domain=${host.toUpperCase()}&from=2026-12-01&to=2026-12-01`,
    );
    expect(res.status).toBe(200);
    expect(res.body.subject).toEqual({ kind: 'domain', hostname: host });
    expect(res.body.totals.clicks).toBe(2);
    expect(res.body.breakdowns.browser).toEqual([{ value: 'Chrome', clicks: 2 }]);
  });
});

// Daily rows for each day from `from` to `to`, inclusive.
function days(
  from: string,
  to: string,
  source: 'edge' | 'shortio',
  clicks = 1,
): Array<[string, 'edge' | 'shortio', number]> {
  const rows: Array<[string, 'edge' | 'shortio', number]> = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000) {
    rows.push([new Date(t).toISOString().slice(0, 10), source, clicks]);
  }
  return rows;
}

describe('GET /stats cutovers', () => {
  const RANGE = 'from=2027-01-01&to=2027-01-31';

  it('marks the first edge day of a domain with short.io history, all-time', async () => {
    const { token, host, link } = await setup();
    await seedDaily(link.id, [
      ...days('2027-01-01', '2027-01-10', 'shortio'),
      ...days('2027-01-08', '2027-01-12', 'edge'),
    ]);
    const res = await callApi(token, 'GET', `/stats?link=${link.id}&${RANGE}`);
    expect(res.status).toBe(200);
    expect(res.body.cutovers).toEqual([{ domain: host, date: '2027-01-08' }]);
    const later = await callApi(token, 'GET', `/stats?link=${link.id}&from=2027-03-01&to=2027-03-31`);
    expect(later.body.cutovers).toEqual([{ domain: host, date: '2027-01-08' }]);
  });

  it('takes the first edge day over every link of the domain, not only the charted one', async () => {
    const { token, host, link } = await setup();
    const sibling = await linkOn(token, host);
    await seedDaily(link.id, [
      ...days('2027-01-01', '2027-01-10', 'shortio'),
      ['2027-01-08', 'edge', 4],
    ]);
    await seedDaily(sibling.id, [['2027-01-06', 'edge', 1]]);
    const res = await callApi(token, 'GET', `/stats?link=${link.id}&${RANGE}`);
    expect(res.body.cutovers).toEqual([{ domain: host, date: '2027-01-06' }]);
  });

  it('lists nothing for edge clicks only', async () => {
    const { token, link } = await setup();
    await seedDaily(link.id, days('2027-01-08', '2027-01-12', 'edge'));
    const res = await callApi(token, 'GET', `/stats?link=${link.id}&${RANGE}`);
    expect(res.body.cutovers).toEqual([]);
  });

  it('lists nothing, not a null date, for short.io history only', async () => {
    const { token, host, link } = await setup();
    await seedDaily(link.id, days('2027-01-01', '2027-01-10', 'shortio'));
    for (const query of [`link=${link.id}`, `domain=${host}`]) {
      const res = await callApi(token, 'GET', `/stats?${query}&${RANGE}`);
      expect(res.status).toBe(200);
      expect(res.body.cutovers, query).toEqual([]);
    }
  });

  it('ignores an edge day with no clicks', async () => {
    const { token, host, link } = await setup();
    await seedDaily(link.id, [
      ['2027-01-02', 'shortio', 5],
      ['2027-01-05', 'edge', 0],
      ['2027-01-08', 'edge', 2],
    ]);
    const res = await callApi(token, 'GET', `/stats?link=${link.id}&${RANGE}`);
    expect(res.body.cutovers).toEqual([{ domain: host, date: '2027-01-08' }]);
  });

  it('ignores a short.io day with no clicks', async () => {
    const { token, host, link } = await setup();
    await seedDaily(link.id, [
      ['2027-01-02', 'shortio', 0],
      ['2027-01-08', 'edge', 2],
    ]);
    for (const query of [`link=${link.id}`, `domain=${host}`]) {
      const res = await callApi(token, 'GET', `/stats?${query}&${RANGE}`);
      expect(res.status).toBe(200);
      expect(res.body.cutovers, query).toEqual([]);
    }
  });

  it('lists a domain once when one link has the history and another the edge clicks', async () => {
    const { token, host, link } = await setup();
    const edgeOnly = await linkOn(token, host);
    await seedDaily(link.id, days('2027-01-01', '2027-01-10', 'shortio'));
    await seedDaily(edgeOnly.id, [
      ['2027-01-09', 'edge', 3],
      ['2027-01-11', 'edge', 1],
    ]);
    // another domain of the account, with its own cutover, is out of scope
    const host2 = await createDomainViaApi(token);
    const elsewhere = await linkOn(token, host2);
    await seedDaily(elsewhere.id, [
      ['2027-01-01', 'shortio', 1],
      ['2027-01-02', 'edge', 1],
    ]);
    const res = await callApi(token, 'GET', `/stats?domain=${host}&${RANGE}`);
    expect(res.body.cutovers).toEqual([{ domain: host, date: '2027-01-09' }]);
  });

  it('lists each domain of a tag, ordered by date', async () => {
    const { token, host, link } = await setup(['t']);
    const host2 = await createDomainViaApi(token);
    const second = await linkOn(token, host2, ['t']);
    await seedDaily(link.id, [
      ['2027-01-01', 'shortio', 1],
      ['2027-01-20', 'edge', 1],
    ]);
    await seedDaily(second.id, [
      ['2027-01-01', 'shortio', 1],
      ['2027-01-04', 'edge', 1],
    ]);
    const res = await callApi(token, 'GET', `/stats?tag=t&${RANGE}`);
    expect(res.body.cutovers).toEqual([
      { domain: host2, date: '2027-01-04' },
      { domain: host, date: '2027-01-20' },
    ]);
  });

  it('orders domains with the same cutover day by hostname', async () => {
    const { token } = await newAccount();
    const hosts = [freshHost(), freshHost()];
    for (const hostname of hosts) {
      await createDomainViaApi(token, hostname);
      const link = await linkOn(token, hostname, ['same']);
      await seedDaily(link.id, [
        ['2027-01-01', 'shortio', 1],
        ['2027-01-05', 'edge', 1],
      ]);
    }
    const res = await callApi(token, 'GET', `/stats?tag=same&${RANGE}`);
    expect(res.body.cutovers).toEqual(
      [...hosts].sort().map((domain) => ({ domain, date: '2027-01-05' })),
    );
  });
});

describe('GET /stats refusals', () => {
  it('needs exactly one subject', async () => {
    const { token, link } = await setup();
    for (const query of ['', `?link=${link.id}&tag=t`]) {
      const res = await callApi(token, 'GET', `/stats${query}`);
      expect(res.status).toBe(400);
      expect(res.body.error).toEqual({
        code: 'invalid_request',
        message: 'Name exactly one of link, tag or domain.',
      });
    }
  });

  it('answers 404 for an unknown or foreign subject', async () => {
    const { token } = await setup();
    const other = await setup(['t']);
    const cases: Array<[string, string]> = [
      [`link=${crypto.randomUUID()}`, 'No such link.'],
      [`link=${other.link.id}`, 'No such link.'],
      ['tag=nope', 'No such tag.'],
      ['tag=t', 'No such tag.'],
      ['domain=nope.example.net', 'No such domain.'],
      [`domain=${other.host}`, 'No such domain.'],
    ];
    for (const [query, message] of cases) {
      const res = await callApi(token, 'GET', `/stats?${query}`);
      expect([query, res.status, res.body.error.code, res.body.error.message]).toEqual([
        query,
        404,
        'not_found',
        message,
      ]);
    }
  });

  it('refuses a bad date and a bad range', async () => {
    const { token, link } = await setup();
    const bad = await callApi(token, 'GET', `/stats?link=${link.id}&from=2026-02-30`);
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('invalid_request');
    const reversed = await callApi(
      token,
      'GET',
      `/stats?link=${link.id}&from=2026-12-10&to=2026-12-01`,
    );
    expect([reversed.status, reversed.body.error.code]).toEqual([400, 'invalid_range']);
  });
});

describe('GET /stats/top-links', () => {
  async function seeded() {
    const { token, host, link } = await setup(['t']);
    const nine = await linkOn(token, host, [], 'Nine');
    const zero = await linkOn(token, host);
    await seedDaily(link.id, [['2026-12-01', 'edge', 2], ['2026-12-02', 'shortio', 3]]);
    await seedDaily(nine.id, [['2026-12-01', 'edge', 9]]);
    await seedDaily(zero.id, [['2026-12-01', 'edge', 0], ['2026-10-01', 'edge', 50]]);
    return { token, host, five: link, nine, zero };
  }
  const RANGE = 'from=2026-12-01&to=2026-12-02';

  it('ranks links with clicks, leaving out those with none', async () => {
    const { token, five, nine, host } = await seeded();
    const res = await callApi(token, 'GET', `/stats/top-links?${RANGE}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.body.from).toBe('2026-12-01');
    expect(res.body.links).toEqual([
      {
        id: nine.id,
        shortUrl: nine.shortUrl,
        title: 'Nine',
        destination: 'https://www.example.com/other',
        clicks: 9,
      },
      {
        id: five.id,
        shortUrl: five.shortUrl,
        title: null,
        destination: 'https://www.example.com/post',
        clicks: 5,
      },
    ]);
    expect(nine.shortUrl.startsWith(`https://${host}/`)).toBe(true);
  });

  it('limits, narrows by tag and by domain, and refuses a bad limit', async () => {
    const { token, host, five, nine } = await seeded();
    const limited = await callApi(token, 'GET', `/stats/top-links?${RANGE}&limit=1`);
    expect(limited.body.links.map((l: { id: string }) => l.id)).toEqual([nine.id]);

    const tagged = await callApi(token, 'GET', `/stats/top-links?${RANGE}&tag=t`);
    expect(tagged.body.links.map((l: { id: string }) => l.id)).toEqual([five.id]);

    const host2 = await createDomainViaApi(token);
    const elsewhere = await linkOn(token, host2);
    await seedDaily(elsewhere.id, [['2026-12-01', 'edge', 4]]);
    const onHost = await callApi(token, 'GET', `/stats/top-links?${RANGE}&domain=${host}`);
    expect(onHost.body.links.map((l: { id: string }) => l.id)).toEqual([nine.id, five.id]);
    const onHost2 = await callApi(token, 'GET', `/stats/top-links?${RANGE}&domain=${host2}`);
    expect(onHost2.body.links.map((l: { id: string }) => l.id)).toEqual([elsewhere.id]);

    expect((await callApi(token, 'GET', '/stats/top-links?limit=0')).status).toBe(400);
    expect((await callApi(token, 'GET', '/stats/top-links?limit=101')).status).toBe(400);
  });

  it('answers 404 for an unknown tag or domain and never counts another account', async () => {
    const { token } = await seeded();
    const tag = await callApi(token, 'GET', '/stats/top-links?tag=nope');
    expect([tag.status, tag.body.error.message]).toEqual([404, 'No such tag.']);
    const domain = await callApi(token, 'GET', '/stats/top-links?domain=nope.example.net');
    expect([domain.status, domain.body.error.message]).toEqual([404, 'No such domain.']);
    const stranger = await newAccount();
    const empty = await callApi(stranger.token, 'GET', `/stats/top-links?${RANGE}`);
    expect(empty.body.links).toEqual([]);
  });
});

describe('stats tools', () => {
  it('get_stats summarises a link range', async () => {
    const { token, host, link } = await setup();
    await seedDaily(link.id, [
      ['2026-12-01', 'edge', 3],
      ['2026-11-30', 'shortio', 5],
      ['2026-12-01', 'shortio', 1],
    ]);
    const res = await callTool(token, 'get_stats', {
      link: link.id,
      from: '2026-11-30',
      to: '2026-12-01',
    });
    expect(res.isError, res.text[0]).toBe(false);
    expect(res.structured.totals.clicks).toBe(9);
    // short.io history and edge clicks: the summary names the cutover
    expect(res.text[0]).toBe(
      `9 clicks from 2026-11-30 to 2026-12-01 (edge 3, short.io 6). Cutover from short.io: ${host} on 2026-12-01.`,
    );
  });

  it('get_stats says 1 click in the singular', async () => {
    const { token, link } = await setup();
    await seedDaily(link.id, [['2026-12-01', 'edge', 1]]);
    const res = await callTool(token, 'get_stats', {
      link: link.id,
      from: '2026-12-01',
      to: '2026-12-01',
    });
    expect(res.text[0]).toBe('1 click from 2026-12-01 to 2026-12-01 (edge 1, short.io 0).');
  });

  it('get_stats names each cutover in its summary', async () => {
    const { token, host, link } = await setup(['t']);
    const host2 = await createDomainViaApi(token);
    const second = await linkOn(token, host2, ['t']);
    await seedDaily(link.id, [
      ['2027-01-01', 'shortio', 2],
      ['2027-01-08', 'edge', 3],
    ]);
    const one = await callTool(token, 'get_stats', {
      link: link.id,
      from: '2027-01-01',
      to: '2027-01-31',
    });
    expect(one.isError, one.text[0]).toBe(false);
    expect(one.text[0]).toBe(
      `5 clicks from 2027-01-01 to 2027-01-31 (edge 3, short.io 2). Cutover from short.io: ${host} on 2027-01-08.`,
    );
    await seedDaily(second.id, [
      ['2027-01-01', 'shortio', 1],
      ['2027-01-04', 'edge', 1],
    ]);
    const two = await callTool(token, 'get_stats', { tag: 't', from: '2027-01-01', to: '2027-01-31' });
    expect(two.text[0]).toBe(
      `7 clicks from 2027-01-01 to 2027-01-31 (edge 4, short.io 3). Cutover from short.io: ${host2} on 2027-01-04. Cutover from short.io: ${host} on 2027-01-08.`,
    );
    expect(two.structured.cutovers).toEqual([
      { domain: host2, date: '2027-01-04' },
      { domain: host, date: '2027-01-08' },
    ]);
  });

  it('get_stats refuses input that fails its schema', async () => {
    const { token } = await newAccount();
    for (const args of [{ link: 'not-a-uuid' }, { tag: 't', from: 20270101 }, { tag: 't', x: 1 }]) {
      const res = await callTool(token, 'get_stats', args);
      expect(res.isError, JSON.stringify(args)).toBe(true);
      expect(res.text[0], JSON.stringify(args)).toContain('Input validation error');
    }
  });

  it('get_stats without a subject is invalid_request', async () => {
    const { token } = await newAccount();
    const res = await callTool(token, 'get_stats', {});
    expect(res.isError).toBe(true);
    expect(res.text[0]).toMatch(/^invalid_request:/);
  });

  it('top_links summarises the ranking', async () => {
    const { token, host, link } = await setup();
    const second = await linkOn(token, host);
    await seedDaily(link.id, [['2026-12-01', 'edge', 1]]);
    await seedDaily(second.id, [['2026-12-01', 'edge', 2]]);
    const res = await callTool(token, 'top_links', {
      limit: 2,
      from: '2026-12-01',
      to: '2026-12-02',
    });
    expect(res.isError, res.text[0]).toBe(false);
    expect(res.text[0]).toBe('Top 2 links from 2026-12-01 to 2026-12-02.');
    expect(res.structured.links.map((l: { id: string }) => l.id)).toEqual([second.id, link.id]);
  });

  it('top_links defaults the limit and refuses a bad one', async () => {
    const { token } = await newAccount();
    const res = await callTool(token, 'top_links');
    expect(res.text[0]).toMatch(/^Top 0 links from \d{4}-\d{2}-\d{2} to \d{4}-\d{2}-\d{2}\.$/);
    const bad = await callTool(token, 'top_links', { limit: 0 });
    expect(bad.isError || bad.rpcError !== null).toBe(true);
  });
});
