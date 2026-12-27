import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { CLOUDFLARE_API } from '../src/cloudflare/client.ts';
import {
  ATTACH_FOLLOW_UPS,
  domainAttach,
  type AttachFollowUp,
} from '../src/commands/domain-attach.ts';
import { UsageError } from '../src/config.ts';
import { COMMANDS, main } from '../src/main.ts';
import { writeSession } from '../src/slingshot/credentials.ts';
import { testDeps, type TestDeps } from './helpers/deps.ts';
import { fakeFetch, jsonReply, type RecordedCall, type Reply } from './helpers/fetch.ts';

const API = 'https://links.example.com';
const CF_TOKEN = 'cf_secret';
const SLING_TOKEN = 'slt_secret_value';
const env = {
  CLOUDFLARE_API_TOKEN: CF_TOKEN,
  CLOUDFLARE_ACCOUNT_ID: 'acc123',
  SLINGSHOT_API_URL: API,
  SLINGSHOT_API_TOKEN: SLING_TOKEN,
};
const ok = (result: unknown) => jsonReply(200, { success: true, result });
const failure = (code: number, message: string) =>
  jsonReply(400, { success: false, errors: [{ code, message }] });

const domainRoute = `GET ${API}/api/domains/aconn.me`;
const zoneRoute = `GET ${CLOUDFLARE_API}/zones?name=aconn.me&account.id=acc123`;
const workerRoute = `GET ${CLOUDFLARE_API}/accounts/acc123/workers/domains?hostname=aconn.me`;
const recordsRoute = `GET ${CLOUDFLARE_API}/zones/z1/dns_records?name=aconn.me&per_page=100`;
const putRoute = `PUT ${CLOUDFLARE_API}/accounts/acc123/workers/domains`;
const deleteRoute = `DELETE ${CLOUDFLARE_API}/zones/z1/dns_records/r1`;
const postRoute = `POST ${CLOUDFLARE_API}/zones/z1/dns_records`;
const agentsRoute = (label: string) =>
  `GET ${CLOUDFLARE_API}/zones/z1/dns_records?name=${label}._agents.aconn.me&per_page=100`;
const dnssecRoute = `GET ${CLOUDFLARE_API}/zones/z1/dnssec`;

const cname = {
  id: 'r1',
  type: 'CNAME',
  name: 'aconn.me',
  content: 'cname.short.io',
  ttl: 1,
  proxied: false,
  comment: 'raw field',
};

// the agent discovery records as already published, so a run through
// main() reaches the real follow-up and writes nothing
const svcb = (label: string) => ({
  id: label,
  type: 'SVCB',
  name: `${label}._agents.aconn.me`,
  content: '1 links.example.com. alpn="h2,h3" port=443',
  ttl: 3600,
  proxied: false,
});
const txt = {
  id: '_catalog',
  type: 'TXT',
  name: '_catalog._agents.aconn.me',
  content: '"url=https://aconn.me/.well-known/ai-catalog.json"',
  ttl: 3600,
  proxied: false,
};

function routes(over: Record<string, Reply | Reply[]> = {}) {
  return {
    [agentsRoute('_index')]: ok([svcb('_index')]),
    [agentsRoute('_mcp')]: ok([svcb('_mcp')]),
    [agentsRoute('_catalog')]: ok([txt]),
    [dnssecRoute]: ok({ status: 'active' }),
    [domainRoute]: jsonReply(200, { hostname: 'aconn.me' }),
    [zoneRoute]: ok([{ id: 'z1', name: 'aconn.me' }]),
    [workerRoute]: ok([]),
    [recordsRoute]: ok([]),
    [putRoute]: ok({ id: 'dom1' }),
    [deleteRoute]: ok({ id: 'r1' }),
    [postRoute]: ok({ id: 'r2' }),
    ...over,
  };
}

function setup(over: Record<string, Reply | Reply[]> = {}) {
  const { fetch, calls } = fakeFetch(routes(over));
  const deps = testDeps({ fetch, env });
  return { deps, calls };
}

const count = (calls: RecordedCall[], method: string) =>
  calls.filter((c) => c.method === method).length;
const output = (deps: TestDeps) => [...deps.stdout, ...deps.stderr].join('\n');
const STAMP = '2026-12-12T00-00-00-000Z';
const hostDir = (deps: TestDeps) =>
  join(deps.cwd, 'slingshot-archive', 'aconn.me');
const recordsFile = (deps: TestDeps) =>
  join(hostDir(deps), `dns-records-before-attach-${STAMP}.json`);
const none = ok([]);

function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? filesUnder(join(dir, entry.name))
      : [join(dir, entry.name)],
  );
}

describe('domain attach', () => {
  it('attaches a domain with no records in one PUT', async () => {
    const { deps, calls } = setup();
    expect(await domainAttach(['aconn.me'], deps, [])).toBe(0);
    expect(count(calls, 'PUT')).toBe(1);
    expect(count(calls, 'DELETE')).toBe(0);
    expect(deps.stdout).toEqual([
      'Attached aconn.me to slingshot-redirect (zone aconn.me).',
    ]);
    expect(existsSync(recordsFile(deps))).toBe(false);
  });

  it('ignores records that are not A, AAAA or CNAME', async () => {
    const mx = { ...cname, id: 'r9', type: 'MX' };
    const { deps, calls } = setup({ [recordsRoute]: ok([mx]) });
    expect(await domainAttach(['aconn.me'], deps, [])).toBe(0);
    expect(count(calls, 'PUT')).toBe(1);
  });

  it('blocks on an existing record and names --replace-records', async () => {
    const { deps, calls } = setup({ [recordsRoute]: ok([cname]) });
    expect(await domainAttach(['aconn.me'], deps)).toBe(1);
    const text = output(deps);
    expect(text).toContain('1 DNS record blocks the attach for aconn.me:');
    expect(text).toContain('CNAME aconn.me → cname.short.io');
    expect(text).toContain(
      'This is the cutover step for aconn.me. Run verify --via first, then rerun with --replace-records.',
    );
    expect(count(calls, 'DELETE') + count(calls, 'PUT')).toBe(0);
  });

  it('counts several blocking records', async () => {
    const aaaa = { ...cname, id: 'r2', type: 'AAAA', content: '2001:db8::1' };
    const { deps } = setup({ [recordsRoute]: ok([cname, aaaa]) });
    expect(await domainAttach(['aconn.me'], deps)).toBe(1);
    expect(output(deps)).toContain('2 DNS records block the attach for aconn.me:');
    expect(output(deps)).toContain('AAAA aconn.me → 2001:db8::1');
  });

  it('saves the records before the first delete, then attaches', async () => {
    let savedBeforeDelete: unknown = null;
    let deps!: TestDeps;
    const made = setup({
      [recordsRoute]: ok([cname]),
      [deleteRoute]: () => {
        savedBeforeDelete = JSON.parse(readFileSync(recordsFile(deps), 'utf8'));
        return ok({ id: 'r1' });
      },
    });
    deps = made.deps;
    expect(await domainAttach(['aconn.me', '--replace-records'], deps, [])).toBe(0);
    expect(savedBeforeDelete).toEqual({
      version: 1,
      hostname: 'aconn.me',
      zone: { id: 'z1', name: 'aconn.me' },
      savedAt: '2026-12-12T00:00:00.000Z',
      records: [cname],
    });
    expect(made.calls.map((c) => c.method).filter((m) => m !== 'GET')).toEqual([
      'DELETE',
      'PUT',
    ]);
    expect(output(deps)).toContain(
      `Attached aconn.me to slingshot-redirect (zone aconn.me). Rollback: delete the three _agents records and the Custom Domain, then restore the records in ${recordsFile(deps)}.`,
    );
    expect(statSync(recordsFile(deps)).mode & 0o777).toBe(0o600);
  });

  it('restores the records when the attach fails', async () => {
    const { deps, calls } = setup({
      [recordsRoute]: [ok([cname]), none],
      [putRoute]: failure(100117, 'conflict'),
    });
    const follow = vi.fn();
    const code = await domainAttach(
      ['aconn.me', '--replace-records'],
      deps,
      [{ name: 'x', run: follow }],
    );
    expect(code).toBe(1);
    expect(count(calls, 'DELETE')).toBe(1);
    const posts = calls.filter((c) => c.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(JSON.parse(posts[0]?.body ?? 'null')).toEqual({
      type: 'CNAME',
      name: 'aconn.me',
      content: 'cname.short.io',
      ttl: 1,
      proxied: false,
      comment: 'raw field',
    });
    expect(output(deps)).toContain(
      `Attach failed: Cloudflare: conflict. Restored 1 DNS record from ${recordsFile(deps)}.`,
    );
    expect(follow).not.toHaveBeenCalled();
  });

  it('tells the operator to restore by hand when the restore fails too', async () => {
    const { deps, calls } = setup({
      [recordsRoute]: [ok([cname]), none],
      [putRoute]: failure(100117, 'conflict'),
      [postRoute]: failure(81057, 'exists'),
    });
    expect(await domainAttach(['aconn.me', '--replace-records'], deps)).toBe(1);
    expect(count(calls, 'POST')).toBe(1);
    const text = output(deps);
    expect(text).toContain('Attach failed: Cloudflare: conflict.');
    expect(text).toContain('Restore failed: Cloudflare: exists. Restore');
    expect(text).toContain(recordsFile(deps));
    expect(text).toContain('Cloudflare dashboard');
  });

  it('restores the records already deleted when a later delete fails', async () => {
    const second = { ...cname, id: 'r2', type: 'A', content: '192.0.2.1' };
    const { deps, calls } = setup({
      [recordsRoute]: [ok([cname, second]), ok([second])],
      [`DELETE ${CLOUDFLARE_API}/zones/z1/dns_records/r2`]: failure(7003, 'no'),
    });
    expect(await domainAttach(['aconn.me', '--replace-records'], deps)).toBe(1);
    expect(count(calls, 'PUT')).toBe(0);
    expect(
      calls
        .filter((c) => c.method === 'POST')
        .map((c) => JSON.parse(c.body ?? 'null').content),
    ).toEqual(['cname.short.io']);
    expect(output(deps)).toContain('Delete failed: Cloudflare: no.');
    expect(output(deps)).toContain('Restored 1 DNS record from');
  });

  it('reports a failed attach when there was nothing to restore', async () => {
    const { deps, calls } = setup({ [putRoute]: failure(1, 'denied') });
    expect(await domainAttach(['aconn.me'], deps)).toBe(1);
    expect(deps.stderr).toEqual(['Attach failed: Cloudflare: denied.']);
    expect(count(calls, 'POST')).toBe(0);
  });

  it('is idempotent: already attached means no write and follow-ups run', async () => {
    const { deps, calls } = setup({
      [workerRoute]: ok([
        { id: 'd', hostname: 'aconn.me', service: 'slingshot-redirect' },
      ]),
    });
    const run = vi.fn(() => Promise.resolve(0));
    expect(await domainAttach(['aconn.me'], deps, [{ name: 'x', run }])).toBe(0);
    expect(deps.stdout).toEqual(['aconn.me is already attached to slingshot-redirect.']);
    expect(count(calls, 'PUT')).toBe(0);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('refuses a hostname attached to another Worker', async () => {
    const { deps, calls } = setup({
      [workerRoute]: ok([{ id: 'd', hostname: 'aconn.me', service: 'other-worker' }]),
    });
    expect(await domainAttach(['aconn.me'], deps)).toBe(1);
    expect(deps.stderr).toEqual([
      'aconn.me is attached to other-worker. Detach it in the Cloudflare dashboard first.',
    ]);
    expect(count(calls, 'PUT')).toBe(0);
  });

  it('refuses a hostname that is not a Slingshot domain, before any Cloudflare call', async () => {
    const { deps, calls } = setup({ [domainRoute]: jsonReply(404, { error: {} }) });
    expect(await domainAttach(['aconn.me'], deps)).toBe(1);
    expect(deps.stderr).toEqual([
      'aconn.me is not a Slingshot domain. Create it first, or pass --verification-host for the verify hostname.',
    ]);
    expect(calls.every((c) => !c.url.startsWith(CLOUDFLARE_API))).toBe(true);
  });

  it('skips the Slingshot check with --verification-host', async () => {
    const { fetch, calls } = fakeFetch(routes());
    const deps = testDeps({
      fetch,
      env: { CLOUDFLARE_API_TOKEN: CF_TOKEN, CLOUDFLARE_ACCOUNT_ID: 'acc123' },
    });
    expect(await domainAttach(['aconn.me', '--verification-host'], deps, [])).toBe(0);
    expect(calls.some((c) => c.url.includes('/api/domains/'))).toBe(false);
    expect(count(calls, 'PUT')).toBe(1);
  });

  it('refuses a Slingshot domain as the verify hostname when the API token is set', async () => {
    const { deps, calls } = setup();
    expect(await domainAttach(['aconn.me', '--verification-host'], deps)).toBe(1);
    expect(deps.stderr).toEqual([
      'aconn.me is a Slingshot domain, so it cannot be the verify hostname: its visitors would get 404 for every slug.',
    ]);
    expect(calls.map((c) => c.url)).toEqual([`${API}/api/domains/aconn.me`]);
  });

  it('checks the verify hostname with a stored session too', async () => {
    const { fetch, calls } = fakeFetch(routes());
    const deps = testDeps({
      fetch,
      env: {
        CLOUDFLARE_API_TOKEN: CF_TOKEN,
        CLOUDFLARE_ACCOUNT_ID: 'acc123',
        SLINGSHOT_API_URL: API,
      },
    });
    writeSession(deps, API, {
      clientId: 'client-1',
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      expiresAt: '2026-12-12T01:00:00.000Z',
    });
    expect(await domainAttach(['aconn.me', '--verification-host'], deps)).toBe(1);
    expect(deps.stderr).toEqual([
      'aconn.me is a Slingshot domain, so it cannot be the verify hostname: its visitors would get 404 for every slug.',
    ]);
    expect(calls.map((c) => c.url)).toEqual([`${API}/api/domains/aconn.me`]);
    expect(calls[0]?.headers.get('authorization')).toBe('Bearer access-1');
  });

  it('makes no Slingshot call for a verify hostname without a sign-in', async () => {
    const { fetch, calls } = fakeFetch(routes());
    const deps = testDeps({
      fetch,
      env: {
        CLOUDFLARE_API_TOKEN: CF_TOKEN,
        CLOUDFLARE_ACCOUNT_ID: 'acc123',
        SLINGSHOT_API_URL: API,
      },
    });
    expect(await domainAttach(['aconn.me', '--verification-host'], deps, [])).toBe(0);
    expect(calls.some((c) => c.url.startsWith(API))).toBe(false);
    expect(count(calls, 'PUT')).toBe(1);
  });

  it('refuses a malformed API URL for a verify hostname without a token', async () => {
    const { fetch, calls } = fakeFetch(routes());
    const deps = testDeps({
      fetch,
      env: {
        CLOUDFLARE_API_TOKEN: CF_TOKEN,
        CLOUDFLARE_ACCOUNT_ID: 'acc123',
        SLINGSHOT_API_URL: `${API}/path`,
      },
    });
    await expect(
      domainAttach(['aconn.me', '--verification-host'], deps),
    ).rejects.toThrow(
      new UsageError('--api-url must be an origin such as https://links.example.com'),
    );
    expect(calls).toEqual([]);
  });

  it('attaches a verify hostname that Slingshot does not have', async () => {
    const { deps, calls } = setup({
      [domainRoute]: jsonReply(404, { error: { code: 'not_found', message: 'No such domain.' } }),
    });
    expect(await domainAttach(['aconn.me', '--verification-host'], deps, [])).toBe(0);
    expect(calls[0]?.url).toBe(`${API}/api/domains/aconn.me`);
    expect(count(calls, 'PUT')).toBe(1);
  });

  it('names no _agents records in the rollback hint for the verify hostname', async () => {
    const { deps } = setup({
      [domainRoute]: jsonReply(404, { error: { code: 'not_found', message: 'No such domain.' } }),
      [recordsRoute]: ok([cname]),
    });
    expect(
      await domainAttach(['aconn.me', '--verification-host', '--replace-records'], deps),
    ).toBe(0);
    expect(deps.stdout.at(-1)).toBe(
      `Attached aconn.me to slingshot-redirect (zone aconn.me). Rollback: delete the Custom Domain, then restore the records in ${recordsFile(deps)}.`,
    );
  });

  it('exits 1 when no zone holds the hostname', async () => {
    const { deps, calls } = setup({
      [zoneRoute]: ok([]),
    });
    expect(await domainAttach(['aconn.me'], deps)).toBe(1);
    expect(deps.stderr).toEqual(['No Cloudflare zone for aconn.me in this account.']);
    expect(count(calls, 'PUT')).toBe(0);
  });

  it('dry run reads, prints the writes and runs follow-ups with dryRun', async () => {
    const { deps, calls } = setup({ [recordsRoute]: ok([cname]) });
    const seen: boolean[] = [];
    const followUp: AttachFollowUp = {
      name: 'x',
      run: (ctx) => {
        seen.push(ctx.dryRun);
        return Promise.resolve(0);
      },
    };
    expect(
      await domainAttach(['aconn.me', '--replace-records', '--dry-run'], deps, [followUp]),
    ).toBe(0);
    expect(calls.every((c) => c.method === 'GET')).toBe(true);
    expect(deps.stdout).toEqual([
      'Would delete CNAME aconn.me → cname.short.io',
      'Would attach aconn.me to slingshot-redirect (zone aconn.me).',
    ]);
    expect(seen).toEqual([true]);
    expect(existsSync(recordsFile(deps))).toBe(false);
  });

  it('runs a follow-up once after the attach with the zone', async () => {
    const { deps } = setup();
    const contexts: unknown[] = [];
    const followUp: AttachFollowUp = {
      name: 'x',
      run: (ctx) => {
        contexts.push({
          hostname: ctx.hostname,
          zone: ctx.zone,
          dryRun: ctx.dryRun,
          verificationHost: ctx.verificationHost,
          adminOrigin: ctx.adminOrigin,
        });
        return Promise.resolve(0);
      },
    };
    expect(await domainAttach(['aconn.me'], deps, [followUp])).toBe(0);
    expect(contexts).toEqual([
      {
        hostname: 'aconn.me',
        zone: { id: 'z1', name: 'aconn.me' },
        dryRun: false,
        verificationHost: false,
        adminOrigin: 'https://links.example.com',
      },
    ]);
  });

  it("returns the first failing follow-up's code", async () => {
    const { deps } = setup();
    const second = vi.fn(() => Promise.resolve(0));
    const code = await domainAttach(['aconn.me'], deps, [
      { name: 'a', run: () => Promise.resolve(1) },
      { name: 'b', run: second },
    ]);
    expect(code).toBe(1);
    expect(second).not.toHaveBeenCalled();
  });

  it('ships the agent discovery records follow-up', () => {
    expect(ATTACH_FOLLOW_UPS.map((f) => f.name)).toEqual(['agent-discovery-records']);
  });
});

describe('domain attach snapshots', () => {
  it('never overwrites the snapshot of an earlier run', async () => {
    const { deps } = setup({ [recordsRoute]: ok([cname]) });
    const earlier = join(hostDir(deps), 'dns-records-before-attach-2026-12-11T00-00-00-000Z.json');
    mkdirSync(hostDir(deps), { recursive: true });
    writeFileSync(earlier, 'earlier run');
    expect(await domainAttach(['aconn.me', '--replace-records'], deps, [])).toBe(0);
    expect(readFileSync(earlier, 'utf8')).toBe('earlier run');
    expect(existsSync(recordsFile(deps))).toBe(true);
  });

  it('prints the snapshot path before the first DELETE', async () => {
    let printed: string[] = [];
    let deps!: TestDeps;
    const made = setup({
      [recordsRoute]: ok([cname]),
      [deleteRoute]: () => {
        printed = [...deps.stdout];
        return ok({ id: 'r1' });
      },
    });
    deps = made.deps;
    expect(await domainAttach(['aconn.me', '--replace-records'], deps, [])).toBe(0);
    expect(printed).toEqual([`Saved 1 DNS record to ${recordsFile(deps)}.`]);
  });
});

describe('domain attach and a restore', () => {
  const limited = jsonReply(429, { success: false, errors: [] });

  it('tells a rate-limited run that nothing changed, exit 3', async () => {
    const { deps, calls } = setup({
      [recordsRoute]: [ok([cname]), none],
      [putRoute]: limited,
    });
    expect(await domainAttach(['aconn.me', '--replace-records'], deps)).toBe(3);
    expect(count(calls, 'PUT')).toBe(3);
    expect(count(calls, 'POST')).toBe(1);
    expect(deps.stderr).toEqual([
      'Cloudflare rate limited the request. Nothing changed and the DNS records are restored. Run the same command again later.',
    ]);
  });

  it('retries the restore through a 429', async () => {
    const { deps, calls } = setup({
      [recordsRoute]: [ok([cname]), none],
      [putRoute]: limited,
      [postRoute]: [limited, ok({ id: 'r2' })],
    });
    expect(await domainAttach(['aconn.me', '--replace-records'], deps)).toBe(3);
    expect(count(calls, 'POST')).toBe(2);
  });

  it('names only the manual restore when the restore is rate limited too', async () => {
    const { deps, calls } = setup({
      [recordsRoute]: [ok([cname]), none],
      [putRoute]: limited,
      [postRoute]: limited,
    });
    expect(await domainAttach(['aconn.me', '--replace-records'], deps)).toBe(1);
    expect(count(calls, 'POST')).toBe(6);
    expect(deps.stderr).toEqual([
      `Restore failed: Cloudflare rate limited the request. Restored 0 of 1 DNS record. Restore the records in ${recordsFile(deps)} in the Cloudflare dashboard now.`,
    ]);
  });

  it('exits 3 with no restore needed when a 429 ends the run unchanged', async () => {
    const { deps, calls } = setup({ [putRoute]: limited });
    expect(await domainAttach(['aconn.me'], deps)).toBe(3);
    expect(count(calls, 'POST')).toBe(0);
    expect(deps.stderr).toEqual([
      'Cloudflare rate limited the request. Nothing changed. Run the same command again later.',
    ]);
  });

  it('retries the listing for the restore through a 429', async () => {
    const { deps, calls } = setup({
      [recordsRoute]: [ok([cname]), limited, limited, limited, none],
      [putRoute]: limited,
    });
    expect(await domainAttach(['aconn.me', '--replace-records'], deps)).toBe(3);
    expect(count(calls, 'POST')).toBe(1);
    expect(deps.stderr).toEqual([
      'Cloudflare rate limited the request. Nothing changed and the DNS records are restored. Run the same command again later.',
    ]);
  });

  it('retries the listing for the restore through a 503 and a network failure', async () => {
    const busy = jsonReply(503, { success: false, errors: [] });
    const dropped = () => {
      throw new TypeError('fetch failed');
    };
    const { deps, calls } = setup({
      [recordsRoute]: [ok([cname]), busy, dropped, busy, none],
      [putRoute]: failure(1, 'denied'),
    });
    expect(await domainAttach(['aconn.me', '--replace-records'], deps)).toBe(1);
    expect(count(calls, 'POST')).toBe(1);
    expect(deps.stderr).toEqual([
      `Attach failed: Cloudflare: denied. Restored 1 DNS record from ${recordsFile(deps)}.`,
    ]);
  });

  it('tries every record and counts what it restored when one fails', async () => {
    const second = { ...cname, id: 'r3', type: 'A', content: '192.0.2.1' };
    const { deps, calls } = setup({
      [recordsRoute]: [ok([cname, second]), none],
      [deleteRoute]: ok({ id: 'r1' }),
      [`DELETE ${CLOUDFLARE_API}/zones/z1/dns_records/r3`]: ok({ id: 'r3' }),
      [putRoute]: failure(1, 'denied'),
      [postRoute]: [failure(81057, 'exists'), ok({ id: 'n' })],
    });
    expect(await domainAttach(['aconn.me', '--replace-records'], deps)).toBe(1);
    expect(count(calls, 'POST')).toBe(2);
    expect(deps.stderr).toEqual([
      'Attach failed: Cloudflare: denied.',
      `Restore failed: Cloudflare: exists. Restored 1 of 2 DNS records. Restore the records in ${recordsFile(deps)} in the Cloudflare dashboard now.`,
    ]);
  });

  it('names only the manual restore when the listing stays rate limited', async () => {
    const { deps, calls } = setup({
      [recordsRoute]: [ok([cname]), limited],
      [putRoute]: limited,
    });
    expect(await domainAttach(['aconn.me', '--replace-records'], deps)).toBe(1);
    expect(count(calls, 'POST')).toBe(0);
    expect(deps.stderr).toEqual([
      `Restore failed: Cloudflare rate limited the request. Restore the records in ${recordsFile(deps)} in the Cloudflare dashboard now.`,
    ]);
  });

  it('sends only string tags', async () => {
    const odd = { ...cname, tags: ['ok', 3] };
    const { deps, calls } = setup({
      [recordsRoute]: [ok([odd]), none],
      [putRoute]: failure(1, 'denied'),
    });
    await domainAttach(['aconn.me', '--replace-records'], deps);
    const post = calls.find((c) => c.method === 'POST');
    expect(JSON.parse(post?.body ?? '{}')).not.toHaveProperty('tags');
  });

  it('restores what is missing from a fresh listing, not what it counted', async () => {
    // the first DELETE failed after Cloudflare had acted on it
    const { deps, calls } = setup({
      [recordsRoute]: [ok([cname]), none],
      [deleteRoute]: failure(1, 'lost'),
    });
    expect(await domainAttach(['aconn.me', '--replace-records'], deps)).toBe(1);
    expect(count(calls, 'POST')).toBe(1);
    expect(output(deps)).toContain('Restored 1 DNS record from');
  });

  it('restores nothing that is still there', async () => {
    const { deps, calls } = setup({
      [recordsRoute]: [ok([cname]), ok([cname])],
      [putRoute]: failure(1, 'denied'),
    });
    expect(await domainAttach(['aconn.me', '--replace-records'], deps)).toBe(1);
    expect(count(calls, 'POST')).toBe(0);
    expect(output(deps)).toContain('Restored 0 DNS records from');
  });

  it('sends comment, tags and settings back when the snapshot has them', async () => {
    const rich = { ...cname, comment: 'short.io', tags: ['a:b'], settings: { flatten_cname: false } };
    const { deps, calls } = setup({
      [recordsRoute]: [ok([rich]), none],
      [putRoute]: failure(1, 'denied'),
    });
    await domainAttach(['aconn.me', '--replace-records'], deps);
    const post = calls.find((c) => c.method === 'POST');
    expect(JSON.parse(post?.body ?? 'null')).toMatchObject({
      comment: 'short.io',
      tags: ['a:b'],
      settings: { flatten_cname: false },
    });
  });

  it('sends no extra fields for a record that has none', async () => {
    const { comment: _omit, ...plain } = cname;
    const { deps, calls } = setup({
      [recordsRoute]: [ok([plain]), none],
      [putRoute]: failure(1, 'denied'),
    });
    await domainAttach(['aconn.me', '--replace-records'], deps);
    const post = calls.find((c) => c.method === 'POST');
    expect(Object.keys(JSON.parse(post?.body ?? '{}')).sort()).toEqual([
      'content', 'name', 'proxied', 'ttl', 'type',
    ]);
  });

  it('names the file when the listing for the restore fails', async () => {
    const { deps } = setup({
      [recordsRoute]: [ok([cname]), failure(7, 'no list')],
      [putRoute]: failure(1, 'denied'),
    });
    expect(await domainAttach(['aconn.me', '--replace-records'], deps)).toBe(1);
    expect(output(deps)).toContain('Restore failed: Cloudflare: no list.');
    expect(output(deps)).toContain(recordsFile(deps));
  });

  it('ends every failure line with exactly one period', async () => {
    const { deps } = setup({
      [recordsRoute]: [ok([cname]), none],
      [putRoute]: new Response('<html>', { status: 500 }),
    });
    expect(await domainAttach(['aconn.me', '--replace-records'], deps)).toBe(1);
    expect(deps.stderr[0]).toMatch(/^Attach failed: Cloudflare answered 500\. Restored 1 DNS record from /);
    expect(output(deps)).not.toContain('..');
  });
});

describe('domain attach usage', () => {
  it('needs the attach subcommand', async () => {
    const deps = testDeps({ env });
    expect(await main(['domain', 'nope'], deps)).toBe(2);
    expect(deps.stderr[0]).toBe('Usage: slingshot domain attach <hostname> [options]');
    expect(await main(['domain'], testDeps({ env }))).toBe(2);
  });

  it('is registered as a command', () => {
    expect(Object.keys(COMMANDS)).toContain('domain');
  });

  it('needs exactly one valid hostname', async () => {
    expect(await main(['domain', 'attach'], testDeps({ env }))).toBe(2);
    expect(await main(['domain', 'attach', 'a.test', 'b.test'], testDeps({ env }))).toBe(2);
    expect(await main(['domain', 'attach', 'a.test/x'], testDeps({ env }))).toBe(2);
  });

  it('exits 2 without the account id', async () => {
    const { CLOUDFLARE_ACCOUNT_ID: _omit, ...rest } = env;
    const { fetch, calls } = fakeFetch(routes());
    const deps = testDeps({ fetch, env: rest });
    expect(await main(['domain', 'attach', 'aconn.me'], deps)).toBe(2);
    expect(deps.stderr[0]).toBe('Pass --account-id or set CLOUDFLARE_ACCOUNT_ID.');
    expect(calls).toHaveLength(0);
  });

  it('takes the account id from a flag', async () => {
    const { CLOUDFLARE_ACCOUNT_ID: _omit, ...rest } = env;
    const { fetch, calls } = fakeFetch(routes());
    const deps = testDeps({ fetch, env: rest });
    expect(
      await main(['domain', 'attach', 'aconn.me', '--account-id', 'acc123'], deps),
    ).toBe(0);
    // the real follow-up ran and found the records already published
    expect(deps.stdout.at(-1)).toBe(
      'Agent discovery records for aconn.me are already published.',
    );
    expect(count(calls, 'POST')).toBe(0);
  });

  it('exits 2 without the Cloudflare token', async () => {
    const deps = testDeps({ env: { ...env, CLOUDFLARE_API_TOKEN: undefined } });
    expect(await main(['domain', 'attach', 'aconn.me'], deps)).toBe(2);
    expect(deps.stderr[0]).toBe('Set CLOUDFLARE_API_TOKEN in the environment.');
  });
});

describe('domain attach and the Cloudflare token', () => {
  const echo = (message: string) =>
    jsonReply(403, {
      success: false,
      errors: [{ code: 10000, message }],
      request: { headers: { authorization: `Bearer ${CF_TOKEN}` } },
    });

  async function leaks(over: Record<string, Reply | Reply[]>, args: string[]) {
    const { deps } = setup(over);
    const code = await main(['domain', 'attach', 'aconn.me', ...args], deps);
    const files = filesUnder(deps.cwd).map((f) => readFileSync(f, 'utf8'));
    return { code, text: [output(deps), ...files].join('\n'), deps };
  }

  it('is in no output or archive file on success', async () => {
    const { code, text, deps } = await leaks({ [recordsRoute]: ok([cname]) }, [
      '--replace-records',
    ]);
    expect(code).toBe(0);
    expect(deps.stdout.at(-1)).toBe(
      'Agent discovery records for aconn.me are already published.',
    );
    expect(text).not.toContain(CF_TOKEN);
    expect(text).not.toContain(SLING_TOKEN);
  });

  it.each([
    ['a lookup', zoneRoute],
    ['a worker domain lookup', workerRoute],
    ['a record lookup', recordsRoute],
  ])('is not printed when %s answers an error that echoes it', async (_n, route) => {
    const { code, text, deps } = await leaks(
      { [route]: echo(`Invalid Authorization: Bearer ${CF_TOKEN}`) },
      [],
    );
    expect(code).toBe(1);
    expect(text).not.toContain(CF_TOKEN);
    expect(deps.stderr.join('\n')).toContain('slingshot: Cloudflare: Invalid');
  });

  it('is not printed or archived when a failed attach is restored', async () => {
    const { code, text } = await leaks(
      {
        [recordsRoute]: [ok([cname]), none],
        [putRoute]: echo(`token ${CF_TOKEN} lacks Workers Scripts Edit`),
        [postRoute]: echo(`also ${CF_TOKEN}`),
      },
      ['--replace-records'],
    );
    expect(code).toBe(1);
    expect(text).not.toContain(CF_TOKEN);
    expect(text).toContain('Restore failed');
  });
});
