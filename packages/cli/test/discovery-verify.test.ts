import { describe, expect, it } from 'vitest';
import { aiCatalog } from '@andrewconnell/slingshot-core/discovery';
import { main } from '../src/main.ts';
import { testDeps } from './helpers/deps.ts';
import { fakeFetch, jsonReply, type Reply } from './helpers/fetch.ts';

const json = (body: unknown): Reply => () => jsonReply(200, body);

const HEX =
  '\\# 37 00 01 05 6c 69 6e 6b 73 07 65 78 61 6d 70 6c 65 03 63 6f 6d 00 00 01 00 06 02 68 32 02 68 33 00 03 00 02 01 bb';
const PRESENT = '1 links.example.com. alpn=h2,h3 port=443';
const CAT = aiCatalog('links.example.com');
const doh = (name: string, type: string) =>
  `GET https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=${type}&do=1`;

function dns(ad = true, over: Record<string, Reply> = {}) {
  const answer = (type: number, data: string) =>
    json({ Status: 0, AD: ad, Answer: [{ type, data }] });
  return {
    [doh('_index._agents.aconn.me', 'SVCB')]: answer(64, HEX),
    [doh('_mcp._agents.aconn.me', 'SVCB')]: answer(64, PRESENT),
    [doh('_catalog._agents.aconn.me', 'TXT')]: answer(
      16,
      '"url=https://aconn.me/.well-known/ai-catalog.json"',
    ),
    ...over,
  };
}

const docs = (over: Record<string, Reply> = {}) => ({
  'GET https://aconn.me/.well-known/ai-catalog.json': json(CAT),
  'GET https://links.example.com/.well-known/ai-catalog.json': json(CAT),
  'GET https://links.example.com/.well-known/mcp/server-card.json': json({}),
  'GET https://links.example.com/openapi.json': json({}),
  ...over,
});

function setup(routes: Record<string, Reply>, env: Record<string, string> = { SLINGSHOT_API_URL: 'https://links.example.com' }) {
  const { fetch, calls } = fakeFetch(routes);
  return { deps: testDeps({ fetch, env }), calls };
}

const verifyArgs = ['verify', '--domain', 'aconn.me', '--discovery'];

describe('verify --discovery', () => {
  it('passes when every record and document is right', async () => {
    const { deps } = setup({ ...dns(), ...docs() });
    expect(await main(verifyArgs, deps)).toBe(0);
    expect(deps.stdout).toEqual([
      'PASS SVCB _index._agents.aconn.me: 1 links.example.com. alpn="h2,h3" port=443 (DNSSEC validated)',
      'PASS SVCB _mcp._agents.aconn.me: 1 links.example.com. alpn="h2,h3" port=443 (DNSSEC validated)',
      'PASS TXT _catalog._agents.aconn.me: url=https://aconn.me/.well-known/ai-catalog.json (DNSSEC validated)',
      'PASS GET https://aconn.me/.well-known/ai-catalog.json: 200',
      'PASS GET https://links.example.com/.well-known/ai-catalog.json: 200',
      'PASS GET https://links.example.com/.well-known/mcp/server-card.json: 200',
      'PASS GET https://links.example.com/openapi.json: 200',
      'aconn.me: 7 checks, 0 failures.',
    ]);
  });

  it('fails the records that DNSSEC did not validate', async () => {
    const { deps } = setup({ ...dns(false), ...docs() });
    expect(await main(verifyArgs, deps)).toBe(1);
    expect(deps.stdout.filter((l) => l.endsWith(': DNSSEC not validated'))).toHaveLength(3);
    expect(deps.stdout.at(-1)).toBe('aconn.me: 7 checks, 3 failures.');
  });

  it('names a missing record and a missing document', async () => {
    const { deps } = setup({
      ...dns(true, {
        [doh('_mcp._agents.aconn.me', 'SVCB')]: json({ Status: 3, AD: true }),
      }),
      ...docs({
        'GET https://links.example.com/.well-known/mcp/server-card.json': () => new Response('', { status: 404 }),
      }),
    });
    expect(await main(verifyArgs, deps)).toBe(1);
    expect(deps.stdout).toContain('FAIL SVCB _mcp._agents.aconn.me: not found (NXDOMAIN)');
    expect(deps.stdout).toContain(
      'FAIL GET https://links.example.com/.well-known/mcp/server-card.json: answered 404',
    );
    expect(deps.stdout.at(-1)).toBe('aconn.me: 7 checks, 2 failures.');
  });

  it('takes the admin origin from --api-url', async () => {
    const { deps } = setup({ ...dns(), ...docs() }, {});
    expect(await main([...verifyArgs, '--api-url', 'https://links.example.com'], deps)).toBe(0);
  });

  it('checks 6 things when the domain is the admin host', async () => {
    const { fetch } = fakeFetch({
      [doh('_index._agents.links.example.com', 'SVCB')]: json({ Status: 0, AD: true, Answer: [{ type: 64, data: PRESENT }] }),
      [doh('_mcp._agents.links.example.com', 'SVCB')]: json({ Status: 0, AD: true, Answer: [{ type: 64, data: PRESENT }] }),
      [doh('_catalog._agents.links.example.com', 'TXT')]: jsonReply(200, {
        Status: 0,
        AD: true,
        Answer: [{ type: 16, data: '"url=https://links.example.com/.well-known/ai-catalog.json"' }],
      }),
      ...docs(),
    });
    const deps = testDeps({ fetch, env: { SLINGSHOT_API_URL: 'https://links.example.com' } });
    expect(await main(['verify', '--domain', 'links.example.com', '--discovery'], deps)).toBe(0);
    expect(deps.stdout.at(-1)).toBe('links.example.com: 6 checks, 0 failures.');
  });
});

describe('verify --discovery usage', () => {
  it.each([
    ['--via', ['--via', 'v.example']],
    ['--live', ['--live']],
  ])('rejects --discovery with %s', async (_n, extra) => {
    const { deps, calls } = setup({});
    expect(await main([...verifyArgs, ...extra], deps)).toBe(2);
    expect(deps.stderr[0]).toBe('Pass exactly one of --via <hostname>, --live or --discovery.');
    expect(calls).toEqual([]);
  });

  it('needs an https admin origin', async () => {
    const { deps } = setup({});
    expect(await main([...verifyArgs, '--api-url', 'http://localhost:8787'], deps)).toBe(2);
    expect(deps.stderr[0]).toBe(
      '--discovery needs the https admin origin in --api-url or SLINGSHOT_API_URL.',
    );
  });

  it('needs an API URL', async () => {
    const { deps } = setup({}, {});
    expect(await main(verifyArgs, deps)).toBe(2);
    expect(deps.stderr[0]).toBe('Pass --api-url or set SLINGSHOT_API_URL.');
  });
});
