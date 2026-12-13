import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { callApi, createDomainViaApi, createLinkViaApi, newAccount } from './helpers/api';
import { seedNotFound, setHealth } from './helpers/clicks';
import { callTool } from './helpers/mcp';

async function domainId(host: string): Promise<string> {
  const row = await env.DB.prepare('SELECT id FROM domain WHERE hostname = ?')
    .bind(host)
    .first<{ id: string }>();
  return row!.id;
}

async function linkOn(token: string, host: string, tags: string[] = []) {
  return createLinkViaApi(token, {
    domain: host,
    destination: 'https://www.example.com/post',
    openGraph: 'skip',
    tags,
  });
}

// An account with a domain and its id.
async function setup() {
  const { token } = await newAccount();
  const host = await createDomainViaApi(token);
  return { token, host, id: await domainId(host) };
}

async function setSchedule(linkId: string, startsAt: string | null, expiresAt: string | null) {
  await env.DB.prepare('UPDATE link SET starts_at = ?, expires_at = ? WHERE id = ?')
    .bind(startsAt, expiresAt, linkId)
    .run();
}

describe('GET /reports/not-found', () => {
  it('sums a path over the range, newest day names the referrer', async () => {
    const { token, host, id } = await setup();
    const sibling = await createDomainViaApi(token);
    const stranger = await setup();
    await seedNotFound(id, [
      ['/old', '2026-12-01', 3, 'a.example'],
      ['/old', '2026-12-02', 4, 'b.example'],
      ['/x', '2026-12-02', 1, null],
      ['/old', '2026-10-01', 50, 'c.example'],
      ['/old', '2026-11-30', 60, 'c.example'],
      ['/old', '2026-12-03', 70, 'c.example'],
      ['/zero', '2026-12-01', 0, null],
    ]);
    await seedNotFound(await domainId(sibling), [
      ['/sib', '2026-12-01', 2, null],
      ['/old', '2026-12-02', 5, 's.example'],
    ]);
    await seedNotFound(stranger.id, [['/old', '2026-12-01', 900, 'z.example']]);

    const res = await callApi(token, 'GET', '/reports/not-found?domain=' + host + '&from=2026-12-01&to=2026-12-02');
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.body.from).toBe('2026-12-01');
    expect(res.body.to).toBe('2026-12-02');
    expect(res.body.paths).toEqual([
      { domain: host, path: '/old', hits: 7, lastSeen: '2026-12-02', lastReferrerHost: 'b.example' },
      { domain: host, path: '/x', hits: 1, lastSeen: '2026-12-02', lastReferrerHost: null },
    ]);

    const all = await callApi(token, 'GET', '/reports/not-found?from=2026-12-01&to=2026-12-02');
    expect(all.body.paths).toEqual([
      { domain: host, path: '/old', hits: 7, lastSeen: '2026-12-02', lastReferrerHost: 'b.example' },
      { domain: sibling, path: '/old', hits: 5, lastSeen: '2026-12-02', lastReferrerHost: 's.example' },
      { domain: sibling, path: '/sib', hits: 2, lastSeen: '2026-12-01', lastReferrerHost: null },
      { domain: host, path: '/x', hits: 1, lastSeen: '2026-12-02', lastReferrerHost: null },
    ]);
  });

  it('reports a null referrer when the latest day has none', async () => {
    const { token, id } = await setup();
    await seedNotFound(id, [
      ['/p', '2026-12-02', 1, null],
      ['/p', '2026-12-01', 2, 'r.example'],
    ]);
    const res = await callApi(token, 'GET', '/reports/not-found?from=2026-12-01&to=2026-12-02');
    expect(res.body.paths).toEqual([
      expect.objectContaining({ path: '/p', hits: 3, lastSeen: '2026-12-02', lastReferrerHost: null }),
    ]);
  });

  it('orders by the summed hits, not the largest row', async () => {
    const { token, id } = await setup();
    await seedNotFound(id, [
      ['/single', '2026-12-01', 5, null],
      ['/sum', '2026-12-01', 3, null],
      ['/sum', '2026-12-02', 3, null],
    ]);
    const res = await callApi(token, 'GET', '/reports/not-found?from=2026-12-01&to=2026-12-02');
    expect(res.body.paths.map((p: { path: string; hits: number }) => [p.path, p.hits])).toEqual([
      ['/sum', 6],
      ['/single', 5],
    ]);
  });

  it('orders ties by hostname, then path', async () => {
    const { token } = await newAccount();
    const a = await createDomainViaApi(token, 'a-host.example.net');
    const b = await createDomainViaApi(token, 'b-host.example.net');
    await seedNotFound(await domainId(b), [['/a', '2026-12-01', 1, null]]);
    await seedNotFound(await domainId(a), [
      ['/z', '2026-12-01', 1, null],
      ['/b', '2026-12-01', 1, null],
    ]);
    const res = await callApi(token, 'GET', '/reports/not-found?from=2026-12-01&to=2026-12-01');
    expect(res.body.paths.map((p: { domain: string; path: string }) => `${p.domain}${p.path}`)).toEqual([
      'a-host.example.net/b',
      'a-host.example.net/z',
      'b-host.example.net/a',
    ]);
  });

  it('limits the paths', async () => {
    const { token, id } = await setup();
    await seedNotFound(id, [
      ['/old', '2026-12-01', 3, null],
      ['/x', '2026-12-01', 1, null],
    ]);
    const res = await callApi(token, 'GET', '/reports/not-found?from=2026-12-01&to=2026-12-02&limit=1');
    expect(res.body.paths.map((p: { path: string }) => p.path)).toEqual(['/old']);
  });

  it('answers an empty list for a domain with no rows, 404 for an unknown or foreign one', async () => {
    const { token } = await setup();
    const other = await createDomainViaApi(token);
    const stranger = await setup();
    const empty = await callApi(token, 'GET', `/reports/not-found?domain=${other}`);
    expect(empty.status).toBe(200);
    expect(empty.body.paths).toEqual([]);
    for (const host of ['nope.example.net', stranger.host]) {
      const res = await callApi(token, 'GET', `/reports/not-found?domain=${host}`);
      expect([res.status, res.body.error.code, res.body.error.message]).toEqual([
        404,
        'not_found',
        'No such domain.',
      ]);
    }
  });

  it('refuses a reversed range and a bad limit', async () => {
    const { token } = await newAccount();
    const range = await callApi(token, 'GET', '/reports/not-found?from=2026-12-02&to=2026-12-01');
    expect([range.status, range.body.error.code]).toEqual([400, 'invalid_range']);
    const limit = await callApi(token, 'GET', '/reports/not-found?limit=201');
    expect(limit.status).toBe(400);
  });
});

describe('GET /reports/health', () => {
  it('counts statuses and schedule, lists problems newest check first', async () => {
    const { token, host } = await setup();
    const ok = await linkOn(token, host);
    const broken = await linkOn(token, host);
    const dns = await linkOn(token, host);
    await linkOn(token, host);
    const expired = await linkOn(token, host);
    await setHealth(ok.id, 'ok', 200, '2026-12-10T00:00:00.000Z');
    await setHealth(broken.id, 'broken', 404, '2026-12-11T00:00:00.000Z');
    await setHealth(dns.id, 'dns_failure', null, '2026-12-12T00:00:00.000Z');
    await setSchedule(expired.id, null, '2020-01-01T00:00:00.000Z');
    // a sibling domain and a stranger's link must not count
    const otherHost = await createDomainViaApi(token);
    const outside = await linkOn(token, otherHost);
    await setHealth(outside.id, 'broken', 500, '2026-12-13T00:00:00.000Z');
    const stranger = await setup();
    const foreign = await linkOn(stranger.token, stranger.host);
    await setHealth(foreign.id, 'broken', 500, '2026-12-13T00:00:00.000Z');

    const res = await callApi(token, 'GET', `/reports/health?domain=${host}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.body.total).toBe(5);
    expect(res.body.checked).toBe(3);
    expect(res.body.unchecked).toBe(2);
    expect(res.body.byStatus).toEqual([
      { status: 'broken', links: 1 },
      { status: 'dns_failure', links: 1 },
      { status: 'ok', links: 1 },
    ]);
    expect(res.body.schedule).toEqual({ active: 4, scheduled: 0, expired: 1 });
    expect(res.body.problems).toEqual([
      {
        id: dns.id,
        shortUrl: dns.shortUrl,
        destination: dns.destination,
        health: { status: 'dns_failure', httpStatus: null, checkedAt: '2026-12-12T00:00:00.000Z' },
      },
      {
        id: broken.id,
        shortUrl: broken.shortUrl,
        destination: broken.destination,
        health: { status: 'broken', httpStatus: 404, checkedAt: '2026-12-11T00:00:00.000Z' },
      },
    ]);

    const limited = await callApi(token, 'GET', `/reports/health?domain=${host}&limit=1`);
    expect(limited.body.problems.map((p: { id: string }) => p.id)).toEqual([dns.id]);
    expect(limited.body.total).toBe(5);
    expect(limited.body.byStatus).toHaveLength(3);

    const whole = await callApi(token, 'GET', '/reports/health');
    expect(whole.body.total).toBe(6);
    expect(whole.body.problems).toHaveLength(3);
  });

  it('counts scheduled links', async () => {
    const { token, host } = await setup();
    const future = await linkOn(token, host);
    await linkOn(token, host);
    await setSchedule(future.id, '2099-01-01T00:00:00.000Z', null);
    const res = await callApi(token, 'GET', `/reports/health?domain=${host}`);
    expect(res.body.schedule).toEqual({ active: 1, scheduled: 1, expired: 0 });
  });

  it('answers zeros for an account with no links', async () => {
    const { token } = await newAccount();
    const res = await callApi(token, 'GET', '/reports/health');
    expect(res.body).toEqual({
      total: 0,
      checked: 0,
      unchecked: 0,
      byStatus: [],
      schedule: { active: 0, scheduled: 0, expired: 0 },
      problems: [],
    });
  });

  it('narrows to a known tag and refuses an unknown tag or domain', async () => {
    const { token, host } = await setup();
    const tagged = await linkOn(token, host, ['t']);
    const plain = await linkOn(token, host);
    await setHealth(tagged.id, 'broken', 404, '2026-12-11T00:00:00.000Z');
    await setHealth(plain.id, 'broken', 404, '2026-12-11T00:00:00.000Z');
    const res = await callApi(token, 'GET', '/reports/health?tag=t');
    expect(res.body.total).toBe(1);
    expect(res.body.problems.map((p: { id: string }) => p.id)).toEqual([tagged.id]);

    const tag = await callApi(token, 'GET', '/reports/health?tag=nope');
    expect([tag.status, tag.body.error.message]).toEqual([404, 'No such tag.']);
    const domain = await callApi(token, 'GET', '/reports/health?domain=nope.example.net');
    expect([domain.status, domain.body.error.message]).toEqual([404, 'No such domain.']);
  });
});

describe('report tools', () => {
  it('not_found_report summarises the paths', async () => {
    const { token, id } = await setup();
    await seedNotFound(id, [
      ['/old', '2026-12-01', 3, null],
      ['/x', '2026-12-02', 1, null],
    ]);
    const res = await callTool(token, 'not_found_report', { from: '2026-12-01', to: '2026-12-02' });
    expect(res.isError, res.text[0]).toBe(false);
    expect(res.text[0]).toBe('2 not-found paths from 2026-12-01 to 2026-12-02.');
    expect(res.structured.paths).toHaveLength(2);
    const one = await callTool(token, 'not_found_report', {
      from: '2026-12-01',
      to: '2026-12-02',
      limit: 1,
    });
    expect(one.text[0]).toBe('1 not-found path from 2026-12-01 to 2026-12-02.');
  });

  it('not_found_report narrows to a domain and refuses an unknown one', async () => {
    const { token, host, id } = await setup();
    const other = await createDomainViaApi(token);
    await seedNotFound(id, [['/a', '2026-12-01', 1, null]]);
    await seedNotFound(await domainId(other), [['/b', '2026-12-01', 1, null]]);
    const res = await callTool(token, 'not_found_report', {
      domain: host,
      from: '2026-12-01',
      to: '2026-12-01',
    });
    expect(res.text[0]).toBe('1 not-found path from 2026-12-01 to 2026-12-01.');
    expect(res.structured.paths.map((p: { path: string }) => p.path)).toEqual(['/a']);
    const bad = await callTool(token, 'not_found_report', { domain: 'nope.example.net' });
    expect(bad.isError).toBe(true);
    expect(bad.text[0]).toBe('not_found: No such domain.');
  });

  it('health_report counts links needing attention by status, not by the limit', async () => {
    const { token, host } = await setup();
    const broken = await linkOn(token, host);
    const dns = await linkOn(token, host);
    await linkOn(token, host);
    await setHealth(broken.id, 'broken', 404, '2026-12-11T00:00:00.000Z');
    await setHealth(dns.id, 'dns_failure', null, '2026-12-12T00:00:00.000Z');
    const res = await callTool(token, 'health_report', { domain: host });
    expect(res.isError, res.text[0]).toBe(false);
    expect(res.text[0]).toBe('2 links need attention; 1 not checked yet.');
    const limited = await callTool(token, 'health_report', { domain: host, limit: 1 });
    expect(limited.text[0]).toBe('2 links need attention; 1 not checked yet.');
    expect(limited.structured.problems).toHaveLength(1);
  });

  it('health_report says needs for exactly one link', async () => {
    const { token, host } = await setup();
    const broken = await linkOn(token, host);
    await setHealth(broken.id, 'broken', 404, '2026-12-11T00:00:00.000Z');
    const res = await callTool(token, 'health_report', {});
    expect(res.text[0]).toBe('1 link needs attention; 0 not checked yet.');
  });

  it('refuses an unknown domain with the REST code', async () => {
    const { token } = await newAccount();
    const res = await callTool(token, 'health_report', { domain: 'nope.example.net' });
    expect(res.isError).toBe(true);
    expect(res.text[0]).toBe('not_found: No such domain.');
  });
});
