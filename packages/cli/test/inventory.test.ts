import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { inventory } from '../src/commands/inventory.ts';
import { COMMANDS, USAGE, main } from '../src/main.ts';
import { SHORTIO_API_ORIGIN } from '../src/shortio/client.ts';
import { TRACKING_WARNING } from '../src/shortio/types.ts';
import { testDeps, type TestDeps } from './helpers/deps.ts';
import { fakeFetch, jsonReply } from './helpers/fetch.ts';
import { shortioDomain, shortioLink } from './fixtures/shortio.ts';

const KEY = 'k_secret';
const A = SHORTIO_API_ORIGIN;
const domainsUrl = `GET ${A}/api/domains?limit=300&offset=0`;
const linksUrl = (id: number) => `GET ${A}/api/links?domain_id=${id}&limit=150`;
const geo = (id: string) => `GET ${A}/link_country/${id}`;
const region = (id: string) => `GET ${A}/link_region/${id}`;

const domainA = shortioDomain();
const domainB = shortioDomain({ id: 202, hostname: 'other.example' });

interface Setup {
  domains?: unknown[];
  links?: Record<number, unknown[]>;
  countries?: Record<string, unknown[]>;
}

function setup(over: Setup = {}) {
  const domains = over.domains ?? [domainA, domainB];
  const links = over.links ?? {
    101: [shortioLink(), shortioLink({ idString: 'lnk_2', path: 'b' })],
    202: [shortioLink({ idString: 'lnk_3', path: 'c' })],
  };
  const routes: Record<string, ReturnType<typeof jsonReply>> = {
    [domainsUrl]: jsonReply(200, domains),
  };
  for (const [id, items] of Object.entries(links)) {
    routes[linksUrl(Number(id))] = jsonReply(200, {
      links: items,
      nextPageToken: null,
    });
    for (const item of items as { idString: string }[]) {
      routes[geo(item.idString)] = jsonReply(
        200,
        over.countries?.[item.idString] ?? [],
      );
      routes[region(item.idString)] = jsonReply(200, []);
    }
  }
  const { fetch, calls } = fakeFetch(routes);
  const deps = testDeps({ fetch, env: { SHORT_IO_API_KEY: KEY } });
  return { deps, calls };
}

function archiveRoot(deps: TestDeps): string {
  return join(deps.cwd, 'slingshot-archive');
}

function readArchive(deps: TestDeps, ...parts: string[]): unknown {
  return JSON.parse(readFileSync(join(archiveRoot(deps), ...parts), 'utf8'));
}

function allFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? allFiles(join(dir, entry.name))
      : [join(dir, entry.name)],
  );
}

describe('inventory', () => {
  it('archives the raw export, then reports', async () => {
    const { deps, calls } = setup();
    expect(await inventory(['--domain', 'aconn.me'], deps)).toBe(0);
    expect(readArchive(deps, 'shortio-domains.json')).toEqual([
      domainA,
      domainB,
    ]);
    expect(readArchive(deps, 'aconn.me', 'shortio-links.json')).toEqual([
      shortioLink(),
      shortioLink({ idString: 'lnk_2', path: 'b' }),
    ]);
    expect(readArchive(deps, 'aconn.me', 'shortio-targeting.json')).toEqual({
      lnk_1: { countries: [], regions: [] },
      lnk_2: { countries: [], regions: [] },
    });
    expect(
      (readArchive(deps, 'inventory.json') as { totals: unknown }).totals,
    ).toEqual({ domains: 1, links: 2, linksWithFindings: 0 });
    expect(readdirSync(archiveRoot(deps)).sort()).toEqual([
      'aconn.me',
      'inventory.json',
      'shortio-domains.json',
    ]);
    expect(calls.every((call) => call.method === 'GET')).toBe(true);
    expect(deps.stdout).toEqual([
      'aconn.me: 2 links, 0 with findings',
      `Inventory written to ${join(archiveRoot(deps), 'inventory.json')}.`,
    ]);
  });

  const many = (n: number) =>
    Array.from({ length: n }, (_, i) =>
      shortioLink({ idString: `l${i}`, path: `s${i}` }),
    );

  it('prints progress per domain on stderr', async () => {
    const { deps } = setup({
      domains: [domainA, domainB],
      links: { 101: many(201), 202: many(1) },
    });
    await inventory([], deps);
    expect(deps.stderr).toEqual([
      'aconn.me: listing links',
      'aconn.me: 201 links, checking targeting',
      'aconn.me: 100 of 201 links checked',
      'aconn.me: 200 of 201 links checked',
      'other.example: listing links',
      'other.example: 1 link, checking targeting',
    ]);
  });

  it('prints no running count after the last link', async () => {
    const { deps } = setup({ domains: [domainA], links: { 101: many(100) } });
    await inventory([], deps);
    expect(deps.stderr).toEqual([
      'aconn.me: listing links',
      'aconn.me: 100 links, checking targeting',
    ]);
  });

  it('keeps every archive file private', async () => {
    const { deps } = setup();
    await inventory([], deps);
    for (const file of allFiles(archiveRoot(deps))) {
      expect(statSync(file).mode & 0o777).toBe(0o600);
    }
  });

  it('reads every domain without --domain, in the --archive-dir', async () => {
    const { deps } = setup();
    const dir = mkdtempSync(join(tmpdir(), 'slingshot-inv-'));
    expect(await inventory(['--archive-dir', dir], deps)).toBe(0);
    expect(deps.stdout[0]).toBe('aconn.me: 2 links, 0 with findings');
    expect(deps.stdout[1]).toBe('other.example: 1 link, 0 with findings');
    expect(readdirSync(dir).sort()).toContain('other.example');
  });

  it('takes --domain more than once and normalizes it', async () => {
    const { deps } = setup();
    await inventory(['--domain', 'ACONN.me', '--domain', 'other.example'], deps);
    expect(deps.stdout).toHaveLength(3);
  });

  it('reports a slug the routing rules would misread', async () => {
    const { deps } = setup({
      links: { 101: [shortioLink({ idString: 'lnk_p', path: 'abc+' })] },
      domains: [domainA],
    });
    expect(await inventory([], deps)).toBe(1);
    expect(deps.stdout[0]).toBe('aconn.me: 1 link, 1 with findings');
    expect(deps.stdout[1]).toBe(
      '  abc+  lnk_p  plus, invalid-slug, misrouted → routes as preview of "abc"',
    );
  });

  it('lists a link feature and a link without a slug', async () => {
    const { deps } = setup({
      domains: [domainA],
      links: {
        101: [
          shortioLink({ idString: 'lnk_g', path: 'g' }),
          shortioLink({ idString: 'lnk_n', path: null }),
        ],
      },
      countries: { lnk_g: [{ country: 'US' }] },
    });
    expect(await inventory([], deps)).toBe(1);
    expect(deps.stdout[1]).toBe('  g  lnk_g  geo-country');
    expect(deps.stdout[2]).toBe('  (no slug)  lnk_n  invalid-slug');
  });

  it('names the verify workaround for a domain with a tracking integration', async () => {
    const run = async (domain: Record<string, unknown>) => {
      const { deps } = setup({ domains: [domain], links: { 101: [shortioLink()] } });
      await inventory([], deps);
      return deps.stdout;
    };
    const lines = await run(shortioDomain({ integrationGA: 'G-1' }));
    expect(lines[1]).toBe('  domain features: domain-tracking-integration');
    expect(lines[2]).toBe(`  ${TRACKING_WARNING}`);
    expect((await run(shortioDomain({ caseSensitive: false }))).join('\n')).not.toContain(
      TRACKING_WARNING,
    );
  });

  it('treats a case-insensitive domain as a finding', async () => {
    const { deps } = setup({
      domains: [shortioDomain({ caseSensitive: false })],
      links: { 101: [shortioLink()] },
    });
    expect(await inventory([], deps)).toBe(1);
    expect(deps.stdout.join('\n')).toContain('case-insensitive');
    expect(deps.stdout[0]).toBe('aconn.me: 1 link, 0 with findings');
    expect(deps.stdout[1]).toBe('  domain features: case-insensitive');
  });

  it('treats a trailing-slash twin as a finding', async () => {
    const { deps } = setup({
      domains: [domainA],
      links: {
        101: [
          shortioLink({ idString: 'l1', path: 'a' }),
          shortioLink({ idString: 'l2', path: 'a/' }),
        ],
      },
    });
    expect(await inventory([], deps)).toBe(1);
    expect(deps.stdout).toContain('  twins: a and a/');
  });

  it('treats an unparsed link or domain as a problem', async () => {
    const { deps } = setup({
      domains: [domainA, { junk: true }],
      links: { 101: [shortioLink(), { junk: true }] },
    });
    expect(await inventory([], deps)).toBe(1);
    expect(deps.stdout).toContain('  1 link could not be parsed.');
    expect(deps.stdout).toContain('1 domain could not be parsed.');
  });

  it('says links and domains when several could not be parsed', async () => {
    const { deps } = setup({
      domains: [domainA, { junk: true }, { junk: 2 }],
      links: { 101: [shortioLink(), { junk: true }, { junk: 2 }] },
    });
    expect(await inventory([], deps)).toBe(1);
    expect(deps.stdout).toContain('  2 links could not be parsed.');
    expect(deps.stdout).toContain('2 domains could not be parsed.');
  });

  it('lists a link whose date was refused and exits 1', async () => {
    const { deps } = setup({
      domains: [domainA],
      links: {
        101: [shortioLink({ idString: 'lnk_d', path: 'd', expiresAt: 'soon' })],
      },
    });
    expect(await inventory([], deps)).toBe(1);
    expect(deps.stdout[1]).toBe('  d  lnk_d  unparsable-date');
  });

  it('records unparsed domains in inventory.json', async () => {
    const { deps } = setup({
      domains: [domainA, { id: -4, hostname: 'bad.example' }, { junk: 1 }],
      links: { 101: [shortioLink()] },
    });
    expect(await inventory([], deps)).toBe(1);
    const report = readArchive(deps, 'inventory.json') as {
      unparsedDomains: unknown;
    };
    expect(report.unparsedDomains).toEqual([
      { shortioId: -4, hostname: 'bad.example' },
      { shortioId: null, hostname: null },
    ]);
  });

  it('does not claim a domain is absent when some failed to parse', async () => {
    const { deps } = setup({
      domains: [domainA, { id: -4, hostname: 'bad.example' }],
    });
    await expect(inventory(['--domain', 'bad.example'], deps)).rejects.toThrow(
      'bad.example may be one of the 1 domain that could not be parsed.',
    );
  });

  it('says "domains" when several could not be parsed', async () => {
    const { deps } = setup({
      domains: [
        domainA,
        { id: -4, hostname: 'bad.example' },
        { id: -5, hostname: 'worse.example' },
      ],
    });
    await expect(inventory(['--domain', 'bad.example'], deps)).rejects.toThrow(
      'bad.example may be one of the 2 domains that could not be parsed.',
    );
  });

  it('refuses an unknown --domain before reading any links', async () => {
    const { deps, calls } = setup();
    await expect(inventory(['--domain', 'nope.test'], deps)).rejects.toThrow(
      'short.io has no domain nope.test.',
    );
    expect(calls).toHaveLength(1);
  });

  it('exits 2 through main on an unknown --domain', async () => {
    const { deps } = setup();
    expect(await main(['inventory', '--domain', 'nope.test'], deps)).toBe(2);
    expect(deps.stderr[0]).toBe('short.io has no domain nope.test.');
  });

  it('needs the key', async () => {
    const deps = testDeps();
    await expect(inventory([], deps)).rejects.toThrow('SHORT_IO_API_KEY');
  });

  it('never writes or prints the key or an error cause', async () => {
    const { deps } = setup({
      links: { 101: [shortioLink({ idString: 'lnk_p', path: 'abc+' })] },
      domains: [domainA],
    });
    await inventory([], deps);
    const files = allFiles(archiveRoot(deps))
      .map((file) => readFileSync(file, 'utf8'))
      .join('\n');
    expect(files).not.toContain(KEY);
    expect(deps.stdout.concat(deps.stderr).join('\n')).not.toContain(KEY);
  });

  it('leaves no secret behind when a request fails with a cause', async () => {
    const leaky = testDeps({
      env: { SHORT_IO_API_KEY: KEY },
      fetch: () =>
        Promise.reject(
          new Error(`down https://api.short.io/x?apiKey=${KEY}`),
        ),
    });
    expect(await main(['inventory'], leaky)).toBe(1);
    expect(leaky.stdout.concat(leaky.stderr).join('\n')).not.toContain(KEY);
    const written = readdirSync(leaky.cwd).flatMap((name) =>
      allFiles(join(leaky.cwd, name)),
    );
    expect(written).toEqual([]);
  });

  it('is registered and listed in the usage text', () => {
    expect(Object.keys(COMMANDS)).toContain('inventory');
    expect(USAGE).toContain('inventory');
  });
});
