import { describe, expect, it } from 'vitest';
import {
  CLOUDFLARE_API,
  cloudflareFromEnv,
  CloudflareClient,
  CloudflareError,
} from '../src/cloudflare/client.ts';
import { testDeps } from './helpers/deps.ts';
import { fakeFetch, jsonReply, type Reply } from './helpers/fetch.ts';

const TOKEN = 'cf_secret';
const ok = (result: unknown) => jsonReply(200, { success: true, result });

function client(routes: Record<string, Reply | Reply[]>) {
  const { fetch, calls } = fakeFetch(routes);
  const deps = testDeps({ fetch });
  return {
    cf: new CloudflareClient({ token: TOKEN, accountId: 'acc123', deps }),
    calls,
    deps,
  };
}

const zones = (name: string) =>
  `GET ${CLOUDFLARE_API}/zones?name=${name}&account.id=acc123`;

describe('CloudflareClient.findZone', () => {
  it('tries the hostname, then its parent, and stops at a match', async () => {
    const { cf, calls } = client({
      [zones('aka.codedeploygo.live')]: ok([]),
      [zones('codedeploygo.live')]: ok([{ id: 'z1', name: 'codedeploygo.live' }]),
    });
    expect(await cf.findZone('aka.codedeploygo.live')).toEqual({
      id: 'z1',
      name: 'codedeploygo.live',
    });
    expect(calls.map((c) => c.url)).toEqual([
      `${CLOUDFLARE_API}/zones?name=aka.codedeploygo.live&account.id=acc123`,
      `${CLOUDFLARE_API}/zones?name=codedeploygo.live&account.id=acc123`,
    ]);
    expect(calls[0]?.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
  });

  it('gives up after the last two-label candidate', async () => {
    const { cf, calls } = client({
      [zones('a.b.example.test')]: ok([]),
      [zones('b.example.test')]: ok([]),
      [zones('example.test')]: ok([]),
    });
    expect(await cf.findZone('a.b.example.test')).toBeNull();
    expect(calls).toHaveLength(3);
  });

  it('refuses a zone without an id and name', async () => {
    const { cf } = client({ [zones('aconn.me')]: ok([{ name: 'aconn.me' }]) });
    await expect(cf.findZone('aconn.me')).rejects.toThrow(/unexpected shape/);
  });
});

describe('CloudflareClient trusts only what it asked for', () => {
  it('skips a zone with another name or another account', async () => {
    const { cf } = client({
      [zones('aconn.me')]: ok([
        { id: 'zx', name: 'other.test' },
        { id: 'zy', name: 'aconn.me', account: { id: 'someone-else' } },
        { id: 'z1', name: 'aconn.me', account: { id: 'acc123' } },
      ]),
    });
    expect(await cf.findZone('aconn.me')).toEqual({ id: 'z1', name: 'aconn.me' });
  });

  it('walks on when no zone entry matches', async () => {
    const { cf, calls } = client({
      [zones('a.aconn.me')]: ok([{ id: 'zx', name: 'other.test' }]),
      [zones('aconn.me')]: ok([{ id: 'z1', name: 'aconn.me' }]),
    });
    expect((await cf.findZone('a.aconn.me'))?.id).toBe('z1');
    expect(calls).toHaveLength(2);
  });

  it('keeps only Worker domains for the hostname', async () => {
    const { cf } = client({
      [`GET ${CLOUDFLARE_API}/accounts/acc123/workers/domains?hostname=aconn.me`]:
        ok([
          { id: 'd0', hostname: 'other.test', service: 'slingshot-redirect' },
          { id: 'd1', hostname: 'aconn.me', service: 'other-worker' },
        ]),
    });
    expect((await cf.listWorkerDomains('aconn.me')).map((d) => d.id)).toEqual(['d1']);
  });

  it('keeps only DNS records with the name asked for', async () => {
    const rec = (id: string, name: string) => ({
      id, type: 'A', name, content: '192.0.2.1', ttl: 1, proxied: false,
    });
    const { cf } = client({
      [`GET ${CLOUDFLARE_API}/zones/z1/dns_records?name=aconn.me&per_page=100`]:
        ok([rec('r1', 'aconn.me'), rec('r2', 'www.aconn.me')]),
    });
    expect((await cf.listDnsRecords('z1', 'aconn.me')).map((r) => r.id)).toEqual(['r1']);
  });

  it('refuses a partial list', async () => {
    const { cf } = client({
      [`GET ${CLOUDFLARE_API}/zones/z1/dns_records?name=aconn.me&per_page=100`]:
        jsonReply(200, {
          success: true,
          result: [{ id: 'r1', type: 'A', name: 'aconn.me', content: 'x', ttl: 1 }],
          result_info: { total_count: 101 },
        }),
    });
    await expect(cf.listDnsRecords('z1', 'aconn.me')).rejects.toThrow(
      'Cloudflare listed 1 of 101 results. Refusing to act on a partial list.',
    );
  });

  it('accepts a list whose total matches', async () => {
    const { cf } = client({
      [zones('aconn.me')]: jsonReply(200, {
        success: true,
        result: [{ id: 'z1', name: 'aconn.me' }],
        result_info: { total_count: 1 },
      }),
    });
    expect((await cf.findZone('aconn.me'))?.id).toBe('z1');
  });
});

describe('CloudflareClient record restore', () => {
  const rec = { type: 'A', name: 'h.test', content: '192.0.2.1', ttl: 1, proxied: true };
  const route = `POST ${CLOUDFLARE_API}/zones/z1/dns_records`;

  it('retries a 429 up to six attempts and nothing else', async () => {
    const limited = jsonReply(429, { success: false, errors: [] });
    const first = client({ [route]: limited });
    await expect(first.cf.createDnsRecord('z1', rec)).rejects.toThrow(
      /kept answering 429 after 6 attempts/,
    );
    expect(first.calls).toHaveLength(6);

    const busy = client({ [route]: jsonReply(503, { success: false, errors: [] }) });
    await expect(busy.cf.createDnsRecord('z1', rec)).rejects.toThrow(
      'Cloudflare answered 503.',
    );
    expect(busy.calls).toHaveLength(1);
  });

  it('lists patiently: six attempts through 429, 5xx and network failures', async () => {
    const list = `GET ${CLOUDFLARE_API}/zones/z1/dns_records?name=h.test&per_page=100`;
    const busy = jsonReply(503, { success: false, errors: [] });
    const dropped = () => {
      throw new TypeError('fetch failed');
    };
    const limited = jsonReply(429, { success: false, errors: [] });
    const recovers = client({ [list]: [busy, dropped, limited, busy, busy, ok([])] });
    expect(await recovers.cf.listDnsRecords('z1', 'h.test', true)).toEqual([]);
    expect(recovers.calls).toHaveLength(6);

    const down = client({ [list]: busy });
    await expect(down.cf.listDnsRecords('z1', 'h.test', true)).rejects.toThrow(
      'Cloudflare answered 503.',
    );
    expect(down.calls).toHaveLength(6);

    // the plain listing keeps three attempts
    const plain = client({ [list]: busy });
    await expect(plain.cf.listDnsRecords('z1', 'h.test')).rejects.toThrow(
      'Cloudflare answered 503.',
    );
    expect(plain.calls).toHaveLength(3);
  });

  it('sends SVCB data in the JSON body', async () => {
    const { cf, calls } = client({ [route]: ok({ id: 'r' }) });
    const svcb = {
      type: 'SVCB',
      name: '_mcp._agents.h.test',
      ttl: 3600,
      proxied: false,
      data: { priority: 1, target: 'links.example.com.', value: 'alpn="h2,h3" port=443' },
    };
    await cf.createDnsRecord('z1', svcb);
    expect(JSON.parse(calls[0]?.body ?? 'null')).toEqual(svcb);
  });

  it('sends comment, tags and settings when given', async () => {
    const { cf, calls } = client({ [route]: ok({ id: 'r' }) });
    await cf.createDnsRecord('z1', {
      ...rec,
      comment: 'kept',
      tags: ['t:1'],
      settings: { flatten_cname: false },
    });
    expect(JSON.parse(calls[0]?.body ?? 'null')).toEqual({
      ...rec,
      comment: 'kept',
      tags: ['t:1'],
      settings: { flatten_cname: false },
    });
  });
});

describe('CloudflareClient reads', () => {
  const dnssec = `GET ${CLOUDFLARE_API}/zones/z1/dnssec`;

  it('reads the DNSSEC status of a zone', async () => {
    const { cf } = client({ [dnssec]: ok({ status: 'active', flags: 257 }) });
    expect(await cf.getDnssecStatus('z1')).toBe('active');
  });

  it.each([
    ['without a status', ok({ flags: 257 })],
    ['as a list', ok([])],
  ])('refuses a DNSSEC answer %s', async (_n, reply) => {
    const { cf } = client({ [dnssec]: reply });
    await expect(cf.getDnssecStatus('z1')).rejects.toThrow(
      'Cloudflare sent an answer in an unexpected shape.',
    );
  });

  it('lists Worker domains for a hostname', async () => {
    const { cf } = client({
      [`GET ${CLOUDFLARE_API}/accounts/acc123/workers/domains?hostname=aconn.me`]:
        ok([{ id: 'd1', hostname: 'aconn.me', service: 'slingshot-redirect' }]),
    });
    expect(await cf.listWorkerDomains('aconn.me')).toEqual([
      { id: 'd1', hostname: 'aconn.me', service: 'slingshot-redirect' },
    ]);
  });

  it('keeps the raw DNS record next to the parsed fields', async () => {
    const raw = {
      id: 'r1',
      type: 'CNAME',
      name: 'aconn.me',
      content: 'cname.short.io',
      ttl: 1,
      proxied: false,
      extra: 'kept',
    };
    const { cf } = client({
      [`GET ${CLOUDFLARE_API}/zones/z1/dns_records?name=aconn.me&per_page=100`]:
        ok([raw]),
    });
    expect(await cf.listDnsRecords('z1', 'aconn.me')).toEqual([
      {
        id: 'r1',
        type: 'CNAME',
        name: 'aconn.me',
        content: 'cname.short.io',
        ttl: 1,
        proxied: false,
        raw,
      },
    ]);
  });

  it('treats a record without a proxied flag as not proxied', async () => {
    const { cf } = client({
      [`GET ${CLOUDFLARE_API}/zones/z1/dns_records?name=h.test&per_page=100`]:
        ok([{ id: 'r', type: 'TXT', name: 'h.test', content: 'x', ttl: 1 }]),
    });
    expect((await cf.listDnsRecords('z1', 'h.test'))[0]?.proxied).toBe(false);
  });

  it.each([
    ['a Worker domain', 'workers/domains?hostname=h.test', [{ id: 1 }], 'w'],
    ['a DNS record', 'zones/z1/dns_records?name=h.test&per_page=100', [{ id: 'r' }], 'd'],
    ['a non-object entry', 'workers/domains?hostname=h.test', ['x'], 'w'],
    ['a non-list result', 'workers/domains?hostname=h.test', { id: 'x' }, 'w'],
    ['a null result', 'workers/domains?hostname=h.test', null, 'w'],
  ])('refuses %s in an unexpected shape', async (_name, path, result, kind) => {
    const prefix = path.startsWith('zones') ? '' : 'accounts/acc123/';
    const { cf } = client({
      [`GET ${CLOUDFLARE_API}/${prefix}${path}`]: ok(result),
    });
    const call =
      kind === 'w'
        ? cf.listWorkerDomains('h.test')
        : cf.listDnsRecords('z1', 'h.test');
    await expect(call).rejects.toThrow(CloudflareError);
  });
});

describe('CloudflareClient writes', () => {
  it('attaches with exactly the documented body', async () => {
    const { cf, calls } = client({
      [`PUT ${CLOUDFLARE_API}/accounts/acc123/workers/domains`]: ok({ id: 'dom1' }),
    });
    expect(
      await cf.attachWorkerDomain({
        hostname: 'aconn.me',
        zoneId: 'z1',
        zoneName: 'aconn.me',
      }),
    ).toEqual({ id: 'dom1' });
    expect(JSON.parse(calls[0]?.body ?? 'null')).toEqual({
      hostname: 'aconn.me',
      service: 'slingshot-redirect',
      zone_id: 'z1',
      zone_name: 'aconn.me',
      enabled: true,
      previews_enabled: false,
    });
    expect(calls[0]?.headers.get('content-type')).toBe('application/json');
  });

  it('refuses an attach answer without an id', async () => {
    const { cf } = client({
      [`PUT ${CLOUDFLARE_API}/accounts/acc123/workers/domains`]: ok([]),
    });
    await expect(
      cf.attachWorkerDomain({ hostname: 'h.test', zoneId: 'z', zoneName: 'h.test' }),
    ).rejects.toThrow(/unexpected shape/);
  });

  it('deletes a record', async () => {
    const { cf, calls } = client({
      [`DELETE ${CLOUDFLARE_API}/zones/z1/dns_records/r1`]: ok({ id: 'r1' }),
    });
    await cf.deleteDnsRecord('z1', 'r1');
    expect(calls).toHaveLength(1);
  });

  it('never retries a record create', async () => {
    const { cf, calls } = client({
      [`POST ${CLOUDFLARE_API}/zones/z1/dns_records`]: jsonReply(503, {
        success: false,
        errors: [{ code: 1, message: 'busy' }],
      }),
    });
    await expect(
      cf.createDnsRecord('z1', {
        type: 'A',
        name: 'h.test',
        content: '192.0.2.1',
        ttl: 1,
        proxied: true,
      }),
    ).rejects.toThrow('Cloudflare: busy');
    expect(calls).toHaveLength(1);
  });

  it('retries a read that answers 503, then reports the answer', async () => {
    const busy = jsonReply(503, { success: false, errors: [{ message: 'busy' }] });
    const { cf, calls } = client({
      [zones('aconn.me')]: [busy, busy, busy],
    });
    await expect(cf.findZone('aconn.me')).rejects.toThrow('Cloudflare: busy');
    expect(calls).toHaveLength(3);
  });
});

describe('CloudflareError', () => {
  const failing = (status: number, body: unknown) =>
    client({ [zones('aconn.me')]: jsonReply(status, body) }).cf.findZone(
      'aconn.me',
    );

  it('joins the error messages', async () => {
    await expect(
      failing(400, {
        success: false,
        errors: [
          { code: 1000, message: 'bad' },
          { code: 1001, message: 'worse' },
        ],
      }),
    ).rejects.toThrow(new CloudflareError('Cloudflare: bad; worse'));
  });

  it('fails an envelope that says success false on a 200', async () => {
    await expect(
      failing(200, { success: false, errors: [{ code: 1, message: 'nope' }] }),
    ).rejects.toThrow('Cloudflare: nope');
  });

  it.each([
    ['no errors list', { success: false }],
    ['empty errors', { success: false, errors: [] }],
    ['errors without messages', { success: false, errors: [{ code: 1 }, 'x', { message: '' }] }],
  ])('names only the status for %s', async (_name, body) => {
    await expect(failing(403, body)).rejects.toThrow(
      new CloudflareError('Cloudflare answered 403.'),
    );
  });

  it('names only the status for a body that is not JSON', async () => {
    const { cf } = client({
      [zones('aconn.me')]: new Response('<html>', { status: 502 }),
    });
    await expect(cf.findZone('aconn.me')).rejects.toThrow(
      new CloudflareError('Cloudflare answered 502.'),
    );
  });

  it('never carries the token, even when Cloudflare echoes it', async () => {
    const error = (await failing(401, {
      success: false,
      errors: [
        { code: 10000, message: `Invalid token Bearer ${TOKEN} for aconn.me` },
      ],
    }).then(
      () => null,
      (e: unknown) => e,
    )) as Error;
    expect(error).toBeInstanceOf(CloudflareError);
    expect(error.message).not.toContain(TOKEN);
    expect(error.message).toContain('[redacted]');
    expect(error.cause).toBeUndefined();
  });

  it('passes a network failure through without the token', async () => {
    const deps = testDeps({
      fetch: () => Promise.reject(new TypeError(`fetch failed ${TOKEN}`)),
    });
    const cf = new CloudflareClient({ token: TOKEN, accountId: 'acc123', deps });
    const error = (await cf.findZone('aconn.me').then(
      () => null,
      (e: unknown) => e,
    )) as Error;
    expect(error.message).toBe('could not reach api.cloudflare.com');
    expect(error.message).not.toContain(TOKEN);
  });
});

describe('cloudflareFromEnv', () => {
  it('reads the token from the environment and the account from a flag', () => {
    const deps = testDeps({ env: { CLOUDFLARE_API_TOKEN: TOKEN } });
    expect(cloudflareFromEnv(deps, 'acc9')).toBeInstanceOf(CloudflareClient);
  });

  it('needs the token and the account', () => {
    expect(() => cloudflareFromEnv(testDeps({ env: {} }), 'a')).toThrow(
      'Set CLOUDFLARE_API_TOKEN in the environment.',
    );
    expect(() =>
      cloudflareFromEnv(testDeps({ env: { CLOUDFLARE_API_TOKEN: TOKEN } }), undefined),
    ).toThrow('Pass --account-id or set CLOUDFLARE_ACCOUNT_ID.');
  });
});
