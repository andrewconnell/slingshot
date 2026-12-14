import { aiCatalog } from '@andrewconnell/slingshot-core/discovery';
import { describe, expect, it } from 'vitest';
import { CLOUDFLARE_API } from '../src/cloudflare/client.ts';
import { domainAttach } from '../src/commands/domain-attach.ts';
import {
  AGENT_RECORD_TTL,
  DOCUMENT_ATTEMPTS,
  DOCUMENT_RETRY_MS,
} from '../src/discovery/attach.ts';
import { main } from '../src/main.ts';
import { testDeps } from './helpers/deps.ts';
import { fakeFetch, jsonReply, type RecordedCall, type Reply } from './helpers/fetch.ts';

const API = 'https://links.example.com';
const env = {
  CLOUDFLARE_API_TOKEN: 'cf_secret',
  CLOUDFLARE_ACCOUNT_ID: 'acc123',
  SLINGSHOT_API_URL: API,
  SLINGSHOT_API_TOKEN: 'slt_secret_value',
};
const ok = (result: unknown) => jsonReply(200, { success: true, result });
const failure = (status: number, code: number, message: string) =>
  jsonReply(status, { success: false, errors: [{ code, message }] });
// fakeFetch clones a plain reply, and a clone's body cannot be
// cancelled alone, so a document the code may discard is built per
// request
const doc = (body: unknown, status = 200): Reply => () => jsonReply(status, body);

const domainRoute = `GET ${API}/api/domains/aconn.me`;
const zoneRoute = `GET ${CLOUDFLARE_API}/zones?name=aconn.me&account.id=acc123`;
const workerRoute = `GET ${CLOUDFLARE_API}/accounts/acc123/workers/domains?hostname=aconn.me`;
const recordsRoute = `GET ${CLOUDFLARE_API}/zones/z1/dns_records?name=aconn.me&per_page=100`;
const putRoute = `PUT ${CLOUDFLARE_API}/accounts/acc123/workers/domains`;
const postRoute = `POST ${CLOUDFLARE_API}/zones/z1/dns_records`;
const dnssecRoute = `GET ${CLOUDFLARE_API}/zones/z1/dnssec`;
const listRoute = (label: string) =>
  `GET ${CLOUDFLARE_API}/zones/z1/dns_records?name=${label}._agents.aconn.me&per_page=100`;
const INDEX = listRoute('_index');
const MCP = listRoute('_mcp');
const CATALOG = listRoute('_catalog');

const SHORT_CATALOG = 'GET https://aconn.me/.well-known/ai-catalog.json';
const DOCUMENTS = [
  SHORT_CATALOG,
  `GET ${API}/.well-known/ai-catalog.json`,
  `GET ${API}/.well-known/mcp/server-card.json`,
  `GET ${API}/openapi.json`,
];
const CAT = aiCatalog('links.example.com');

const COMMENT = 'Slingshot agent discovery';
const svcbBody = (label: string) => ({
  type: 'SVCB',
  name: `${label}._agents.aconn.me`,
  ttl: 3600,
  proxied: false,
  data: { priority: 1, target: 'links.example.com.', value: 'alpn="h2,h3" port=443' },
  comment: COMMENT,
});
const txtBody = {
  type: 'TXT',
  name: '_catalog._agents.aconn.me',
  ttl: 3600,
  proxied: false,
  content: '"url=https://aconn.me/.well-known/ai-catalog.json"',
  comment: COMMENT,
};

// records as a runbook adds them by hand: TTL 300, the port quoted,
// the target without a trailing dot
const handSvcb = (label: string) => ({
  id: label,
  type: 'SVCB',
  name: `${label}._agents.aconn.me`,
  content: '1 links.example.com alpn="h2,h3" port="443"',
  ttl: 300,
  proxied: false,
});
const handTxt = {
  id: '_catalog',
  type: 'TXT',
  name: '_catalog._agents.aconn.me',
  content: '"url=https://aconn.me/.well-known/ai-catalog.json"',
  ttl: 300,
  proxied: false,
};

const CREATED = [
  'Created SVCB _index._agents.aconn.me → 1 links.example.com. alpn="h2,h3" port=443',
  'Created SVCB _mcp._agents.aconn.me → 1 links.example.com. alpn="h2,h3" port=443',
  'Created TXT _catalog._agents.aconn.me → url=https://aconn.me/.well-known/ai-catalog.json',
];
const CHECK = 'Check them with: slingshot verify --domain aconn.me --discovery';
const WAITING = 'Waiting up to 2 minutes for the agent discovery documents of aconn.me to answer 200.';
const NOT_PUBLISHED = 'Agent discovery records for aconn.me were not published, because these documents do not answer 200:';
const AGAIN = 'Run slingshot domain attach aconn.me again once they do.';
const FIX = 'Fix or delete them in the Cloudflare dashboard, then run slingshot domain attach aconn.me again.';

function routes(over: Record<string, Reply | Reply[]> = {}) {
  return {
    [domainRoute]: jsonReply(200, { hostname: 'aconn.me' }),
    [zoneRoute]: ok([{ id: 'z1', name: 'aconn.me' }]),
    [workerRoute]: ok([]),
    [recordsRoute]: ok([]),
    [putRoute]: ok({ id: 'dom1' }),
    [postRoute]: ok({ id: 'new' }),
    [dnssecRoute]: ok({ status: 'active' }),
    [INDEX]: ok([]),
    [MCP]: ok([]),
    [CATALOG]: ok([]),
    [DOCUMENTS[0] as string]: doc(CAT),
    [DOCUMENTS[1] as string]: doc(CAT),
    [DOCUMENTS[2] as string]: doc({}),
    [DOCUMENTS[3] as string]: doc({}),
    ...over,
  };
}

function setup(over: Record<string, Reply | Reply[]> = {}, envOver: Record<string, string | undefined> = {}) {
  const { fetch, calls } = fakeFetch(routes(over));
  const deps = testDeps({ fetch, env: { ...env, ...envOver } });
  return { deps, calls };
}

const posts = (calls: RecordedCall[]) =>
  calls.filter((c) => c.method === 'POST').map((c) => JSON.parse(c.body ?? 'null'));
const documentCalls = (calls: RecordedCall[]) =>
  calls.filter((c) => !c.url.startsWith(CLOUDFLARE_API) && !c.url.includes('/api/'));
const agentCalls = (calls: RecordedCall[]) =>
  calls.filter((c) => c.url.includes('_agents') || c.url.endsWith('/dnssec'));

describe('domain attach writes the agent discovery records', () => {
  it('uses the planned TTL and wait', () => {
    expect([AGENT_RECORD_TTL, DOCUMENT_ATTEMPTS, DOCUMENT_RETRY_MS]).toEqual([3600, 12, 10000]);
  });

  it('creates the three records after the documents answer 200', async () => {
    const { deps, calls } = setup();
    expect(await domainAttach(['aconn.me'], deps)).toBe(0);
    expect(posts(calls)).toEqual([svcbBody('_index'), svcbBody('_mcp'), txtBody]);
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.url)).toEqual([
      `${CLOUDFLARE_API}/zones/z1/dns_records`,
      `${CLOUDFLARE_API}/zones/z1/dns_records`,
      `${CLOUDFLARE_API}/zones/z1/dns_records`,
    ]);
    expect(deps.stdout).toEqual([
      'Attached aconn.me to slingshot-redirect (zone aconn.me).',
      ...CREATED,
      CHECK,
    ]);
    expect(deps.stderr).toEqual([]);
    // every document was checked before the first record was written
    const firstPost = calls.findIndex((c) => c.method === 'POST');
    const checked = calls.slice(0, firstPost).map((c) => `${c.method} ${c.url}`);
    for (const route of DOCUMENTS) expect(checked).toContain(route);
  });

  it('writes nothing while the shortlink catalog answers 404', async () => {
    const { deps, calls } = setup({ [SHORT_CATALOG]: doc({}, 404) });
    expect(await domainAttach(['aconn.me'], deps)).toBe(1);
    expect(posts(calls)).toEqual([]);
    expect(deps.sleeps).toEqual(Array.from({ length: 11 }, () => 10000));
    expect(
      calls.filter((c) => `${c.method} ${c.url}` === SHORT_CATALOG),
    ).toHaveLength(12);
    expect(deps.stderr).toEqual([
      WAITING,
      NOT_PUBLISHED,
      '  https://aconn.me/.well-known/ai-catalog.json: answered 404',
      AGAIN,
    ]);
  });

  it('writes the records once the shortlink catalog comes up', async () => {
    const { deps, calls } = setup({ [SHORT_CATALOG]: [doc({}, 404), doc(CAT)] });
    expect(await domainAttach(['aconn.me'], deps)).toBe(0);
    expect(deps.sleeps).toEqual([10000]);
    expect(posts(calls)).toHaveLength(3);
    // one line when the wait starts, none per attempt
    expect(deps.stderr).toEqual([WAITING]);
  });

  it('writes nothing while the shortlink catalog lists another admin host', async () => {
    const { deps, calls } = setup({ [SHORT_CATALOG]: doc(aiCatalog('other.example')) });
    expect(await domainAttach(['aconn.me'], deps)).toBe(1);
    expect(posts(calls)).toEqual([]);
    expect(deps.sleeps).toHaveLength(DOCUMENT_ATTEMPTS - 1);
    expect(deps.stderr).toEqual([
      WAITING,
      NOT_PUBLISHED,
      '  https://aconn.me/.well-known/ai-catalog.json: entry https://other.example/.well-known/mcp/server-card.json is not on links.example.com',
      AGAIN,
    ]);
    // the other admin host is never requested
    expect(calls.some((c) => c.url.startsWith('https://other.example/'))).toBe(false);
  });

  it('writes nothing while an admin host document fails', async () => {
    const { deps, calls } = setup({ [DOCUMENTS[2] as string]: doc({}, 404) });
    expect(await domainAttach(['aconn.me'], deps)).toBe(1);
    expect(posts(calls)).toEqual([]);
    expect(deps.stderr).toEqual([
      WAITING,
      NOT_PUBLISHED,
      '  https://links.example.com/.well-known/mcp/server-card.json: answered 404',
      AGAIN,
    ]);
  });

  it('refuses a foreign record added during the document wait', async () => {
    const foreign = { ...handSvcb('_mcp'), id: 'f', content: '1 www.example.com. alpn="h2" port=443' };
    const { deps, calls } = setup({ [MCP]: [ok([]), ok([foreign])] });
    expect(await domainAttach(['aconn.me'], deps)).toBe(1);
    expect(posts(calls)).toEqual([]);
    expect(calls.filter((c) => `${c.method} ${c.url}` === MCP)).toHaveLength(2);
    expect(deps.stderr).toEqual([
      '1 DNS record conflicts with the agent discovery records for aconn.me:',
      '  SVCB _mcp._agents.aconn.me → 1 www.example.com. alpn="h2" port=443',
      FIX,
    ]);
  });

  it('creates only what is still missing after the document wait', async () => {
    const { deps, calls } = setup({
      [INDEX]: [ok([]), ok([handSvcb('_index')])],
      [MCP]: [ok([]), ok([handSvcb('_mcp')])],
    });
    expect(await domainAttach(['aconn.me'], deps)).toBe(0);
    expect(posts(calls)).toEqual([txtBody]);
  });

  it('creates nothing when every record appeared during the document wait', async () => {
    const { deps, calls } = setup({
      [INDEX]: [ok([]), ok([handSvcb('_index')])],
      [MCP]: [ok([]), ok([handSvcb('_mcp')])],
      [CATALOG]: [ok([]), ok([handTxt])],
    });
    expect(await domainAttach(['aconn.me'], deps)).toBe(0);
    expect(posts(calls)).toEqual([]);
    expect(deps.stdout.at(-1)).toBe('Agent discovery records for aconn.me are already published.');
  });

  it('prints Cloudflare and document text without control characters', async () => {
    const sneaky = { ...handSvcb('_index'), content: '1 www.example.com.\u001b[2J\u009b31m alpn="h2"\u0085' };
    const { deps } = setup({
      [dnssecRoute]: ok({ status: 'pend\u0007ing\u009d' }),
      [INDEX]: ok([sneaky]),
    });
    expect(await domainAttach(['aconn.me'], deps)).toBe(1);
    expect(deps.stderr).toEqual([
      'DNSSEC is pending on zone aconn.me. Agents treat DNS-AID records as unvalidated without it: enable DNSSEC in the Cloudflare dashboard (DNS > Settings), then run slingshot verify --domain aconn.me --discovery.',
      '1 DNS record conflicts with the agent discovery records for aconn.me:',
      '  SVCB _index._agents.aconn.me → 1 www.example.com.[2J31m alpn="h2"',
      FIX,
    ]);
  });

  it('prints a failing catalog entry URL without control characters', async () => {
    const bad = { ...CAT, entries: [{ url: 'https://other.example/\u001b]8;;x\u0007\u009b' }] };
    const { deps } = setup({ [SHORT_CATALOG]: doc(bad) });
    expect(await domainAttach(['aconn.me'], deps)).toBe(1);
    expect(deps.stderr).toContain(
      '  https://aconn.me/.well-known/ai-catalog.json: entry https://other.example/]8;;x is not on links.example.com',
    );
  });

  it('leaves records that are already published alone', async () => {
    const { deps, calls } = setup({
      [INDEX]: ok([handSvcb('_index')]),
      [MCP]: ok([handSvcb('_mcp')]),
      [CATALOG]: ok([handTxt]),
    });
    expect(await domainAttach(['aconn.me'], deps)).toBe(0);
    expect(posts(calls)).toEqual([]);
    expect(documentCalls(calls)).toEqual([]);
    expect(deps.stdout.at(-1)).toBe('Agent discovery records for aconn.me are already published.');
  });

  it('creates only the records that are missing', async () => {
    const { deps, calls } = setup({ [CATALOG]: ok([handTxt]) });
    expect(await domainAttach(['aconn.me'], deps)).toBe(0);
    expect(posts(calls)).toEqual([svcbBody('_index'), svcbBody('_mcp')]);
    expect(deps.stdout.slice(-3)).toEqual([CREATED[0], CREATED[1], CHECK]);
  });

  it.each([
    [
      'a different SVCB',
      INDEX,
      { ...handSvcb('_index'), content: '1 www.example.com. alpn="h2" port=443' },
      'SVCB _index._agents.aconn.me → 1 www.example.com. alpn="h2" port=443',
    ],
    [
      'a CNAME',
      MCP,
      { id: 'c', type: 'CNAME', name: '_mcp._agents.aconn.me', content: 'elsewhere.example.com', ttl: 1, proxied: false },
      'CNAME _mcp._agents.aconn.me → elsewhere.example.com',
    ],
  ])('refuses %s at an agent record name and writes nothing', async (_n, route, record, line) => {
    const { deps, calls } = setup({ [route]: ok([record]) });
    expect(await domainAttach(['aconn.me'], deps)).toBe(1);
    expect(posts(calls)).toEqual([]);
    expect(documentCalls(calls)).toEqual([]);
    expect(deps.stderr).toEqual([
      '1 DNS record conflicts with the agent discovery records for aconn.me:',
      `  ${line}`,
      'Fix or delete them in the Cloudflare dashboard, then run slingshot domain attach aconn.me again.',
    ]);
  });

  it('lists every conflict, and not a published record next to one', async () => {
    const otherTxt = { ...handTxt, id: 'x', content: '"v=spf1 -all"' };
    const cname = { id: 'c', type: 'CNAME', name: '_mcp._agents.aconn.me', content: 'elsewhere.example.com', ttl: 1, proxied: false };
    const { deps, calls } = setup({
      [MCP]: ok([cname]),
      [CATALOG]: ok([handTxt, otherTxt]),
    });
    expect(await domainAttach(['aconn.me'], deps)).toBe(1);
    expect(posts(calls)).toEqual([]);
    expect(deps.stderr).toEqual([
      '2 DNS records conflict with the agent discovery records for aconn.me:',
      '  CNAME _mcp._agents.aconn.me → elsewhere.example.com',
      '  TXT _catalog._agents.aconn.me → "v=spf1 -all"',
      'Fix or delete them in the Cloudflare dashboard, then run slingshot domain attach aconn.me again.',
    ]);
  });

  it('prints the records a dry run would create, with only GETs', async () => {
    const { deps, calls } = setup();
    expect(await domainAttach(['aconn.me', '--dry-run'], deps)).toBe(0);
    expect(calls.every((c) => c.method === 'GET')).toBe(true);
    expect(documentCalls(calls)).toEqual([]);
    expect(deps.stdout).toEqual([
      'Would attach aconn.me to slingshot-redirect (zone aconn.me).',
      ...CREATED.map((line) => line.replace('Created', 'Would create')),
    ]);
  });

  it('does nothing for the verify hostname', async () => {
    const { deps, calls } = setup({}, { SLINGSHOT_API_TOKEN: undefined });
    expect(await domainAttach(['aconn.me', '--verification-host'], deps)).toBe(0);
    expect(agentCalls(calls)).toEqual([]);
    expect(posts(calls)).toEqual([]);
    expect(deps.stdout).toEqual(['Attached aconn.me to slingshot-redirect (zone aconn.me).']);
  });

  it('needs an https admin origin', async () => {
    const { deps, calls } = setup(
      { 'GET http://localhost:8787/api/domains/aconn.me': jsonReply(200, { hostname: 'aconn.me' }) },
      { SLINGSHOT_API_URL: 'http://localhost:8787' },
    );
    expect(await domainAttach(['aconn.me'], deps)).toBe(1);
    expect(posts(calls)).toEqual([]);
    expect(agentCalls(calls)).toEqual([]);
    expect(deps.stderr).toEqual([
      'Agent discovery records need the https admin origin in --api-url or SLINGSHOT_API_URL.',
    ]);
  });

  it('warns when DNSSEC is not active and still writes', async () => {
    const { deps, calls } = setup({ [dnssecRoute]: ok({ status: 'pending' }) });
    expect(await domainAttach(['aconn.me'], deps)).toBe(0);
    expect(deps.stderr).toEqual([
      'DNSSEC is pending on zone aconn.me. Agents treat DNS-AID records as unvalidated without it: enable DNSSEC in the Cloudflare dashboard (DNS > Settings), then run slingshot verify --domain aconn.me --discovery.',
    ]);
    expect(posts(calls)).toHaveLength(3);
  });

  it('warns when Cloudflare refuses the DNSSEC read and still writes', async () => {
    const { deps, calls } = setup({
      [dnssecRoute]: failure(403, 10000, 'Authentication error'),
    });
    expect(await domainAttach(['aconn.me'], deps)).toBe(0);
    expect(deps.stderr).toEqual([
      'Could not read the DNSSEC status of zone aconn.me: Cloudflare: Authentication error.',
    ]);
    expect(posts(calls)).toHaveLength(3);
  });

  it('ends the run, exit 3, when the DNSSEC read stays rate limited', async () => {
    const limited = jsonReply(429, { success: false, errors: [] });
    const { deps, calls } = setup({ [dnssecRoute]: limited });
    expect(await main(['domain', 'attach', 'aconn.me'], deps)).toBe(3);
    expect(calls.filter((c) => c.url.endsWith('/dnssec'))).toHaveLength(3);
    expect(posts(calls)).toEqual([]);
  });

  it('counts what it created when a create fails', async () => {
    const { deps, calls } = setup({
      [postRoute]: [ok({ id: 'n1' }), failure(400, 9000, 'DNS Validation Error'), ok({ id: 'n3' })],
    });
    expect(await domainAttach(['aconn.me'], deps)).toBe(1);
    expect(posts(calls)).toHaveLength(2);
    expect(deps.stdout.filter((l) => l.startsWith('Created'))).toEqual([CREATED[0]]);
    expect(deps.stdout).not.toContain(CHECK);
    expect(deps.stderr).toEqual([
      'Created 1 of 3 agent discovery records. Cloudflare: DNS Validation Error. Run slingshot domain attach aconn.me again to finish.',
    ]);
  });

  it('prints a Cloudflare error without control characters', async () => {
    const { deps } = setup({ [postRoute]: failure(400, 9000, 'bad\u001b[31m\u0090 value') });
    expect(await domainAttach(['aconn.me'], deps)).toBe(1);
    expect(deps.stderr).toEqual([
      'Created 0 of 3 agent discovery records. Cloudflare: bad[31m value. Run slingshot domain attach aconn.me again to finish.',
    ]);
  });

  it('exits 3 when a create stays rate limited', async () => {
    const limited = jsonReply(429, { success: false, errors: [] });
    const { deps } = setup({ [postRoute]: limited });
    expect(await domainAttach(['aconn.me'], deps)).toBe(3);
    expect(deps.stderr).toEqual([
      'Cloudflare rate limited the request. Created 0 of 3 agent discovery records. Run the same command again later.',
    ]);
  });

  it('says record, not records, when one is missing', async () => {
    const { deps } = setup({
      [INDEX]: ok([handSvcb('_index')]),
      [CATALOG]: ok([handTxt]),
      [postRoute]: failure(400, 9000, 'no'),
    });
    expect(await domainAttach(['aconn.me'], deps)).toBe(1);
    expect(deps.stderr).toEqual([
      'Created 0 of 1 agent discovery record. Cloudflare: no. Run slingshot domain attach aconn.me again to finish.',
    ]);
  });

  it('creates the missing records on a host that is already attached', async () => {
    const { deps, calls } = setup({
      [workerRoute]: ok([{ id: 'd', hostname: 'aconn.me', service: 'slingshot-redirect' }]),
      [MCP]: ok([handSvcb('_mcp')]),
    });
    expect(await domainAttach(['aconn.me'], deps)).toBe(0);
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
    expect(posts(calls)).toEqual([svcbBody('_index'), txtBody]);
    expect(deps.stdout[0]).toBe('aconn.me is already attached to slingshot-redirect.');
  });
});
