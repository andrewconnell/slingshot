import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  compareObserved,
  probeUrl,
  VERIFY_TIMEOUT_MS,
  VERIFY_USER_AGENT,
  verify,
  type Observed,
} from '../src/commands/verify.ts';
import { RateLimitedError } from '../src/http.ts';
import { COMMANDS, main, USAGE } from '../src/main.ts';
import { SHORTIO_API_ORIGIN } from '../src/shortio/client.ts';
import { TRACKING_WARNING } from '../src/shortio/types.ts';
import { VERSION } from '../src/version.ts';
import { shortioDomain, shortioLink } from './fixtures/shortio.ts';
import { PAGE_LIMIT_BYTES, RATE_LIMITED, UNRECOGNIZED_PAGE } from '../src/probe.ts';
import { testDeps, type TestDeps } from './helpers/deps.ts';
import { brokenBodyReply, fakeFetch, jsonReply, type RecordedCall, type Reply } from './helpers/fetch.ts';

const API = 'https://links.example.com';
const VIA = 'verify.example.net';
const env = {
  SLINGSHOT_API_URL: API,
  SLINGSHOT_API_TOKEN: 'slt_secret_value',
  SHORT_IO_API_KEY: 'k_secret',
};
// --live needs no short.io key
const noKey = { SLINGSHOT_API_URL: API, SLINGSHOT_API_TOKEN: 'slt_secret_value' };
const slingLinks = `GET ${API}/api/links?domain=aconn.me&limit=200`;
const shortioDomains = `GET ${SHORTIO_API_ORIGIN}/api/domains?limit=300&offset=0`;
const shortioLinks = `GET ${SHORTIO_API_ORIGIN}/api/links?domain_id=101&limit=150`;
const DEST = 'https://www.example.com/';

// reason: JSON read back from the archive
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

function apiLink(slug: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: `id-${slug}`,
    domain: 'aconn.me',
    slug,
    shortUrl: `https://aconn.me/${slug}`,
    destination: DEST,
    title: null,
    status: 302,
    tags: [],
    utm: { source: null, medium: null, campaign: null, term: null, content: null },
    expiresAt: null,
    expiredDestination: null,
    source: 'shortio-import',
    shortioId: `lnk_${slug}`,
    createdAt: '2021-01-01T00:00:00.000Z',
    updatedAt: '2021-01-01T00:00:00.000Z',
    ...over,
  };
}

const imported = [apiLink('a'), apiLink('b'), apiLink('c')];
/** short.io's own list of the domain's links, by slug. */
const onShortio = (...slugs: string[]) =>
  slugs.map((slug) => shortioLink({ idString: `lnk_${slug}`, path: slug }));
const withCreated = [...imported, apiLink('own', { source: 'created', shortioId: null })];

function redirect(status: number, location: string | null, body = false): Response {
  return new Response(body ? 'moved' : null, {
    status,
    headers: location === null ? {} : { location },
  });
}

const HTML = { 'content-type': 'text/html; charset=utf-8' };
const html = (tag: string) =>
  new Response(`<html><head>${tag}</head></html>`, { status: 200, headers: HTML });
const refreshTo = (url: string) =>
  `<meta http-equiv="refresh" content="0; url=${url.replaceAll('&', '&amp;')}">`;

const shortio = (slug: string) => `GET https://aconn.me/${slug}`;
const viaUrl = (slug: string) => `GET https://${VIA}/${slug}`;

interface Init {
  links?: unknown[];
  shortio?: unknown[];
  routes?: Record<string, Reply | Reply[]>;
  deps?: TestDeps;
}

/** Every slug answers 301 to DEST on short.io and through the verify host. */
function setup(over: Init = {}) {
  const links = over.links ?? withCreated;
  const routes: Record<string, Reply | Reply[]> = {
    [slingLinks]: jsonReply(200, { links, nextCursor: null }),
    [shortioDomains]: jsonReply(200, [shortioDomain()]),
    [shortioLinks]: jsonReply(200, {
      links: over.shortio ?? onShortio('a', 'b', 'c'),
      nextPageToken: null,
    }),
  };
  for (const slug of ['a', 'b', 'c', 'own', 'd']) {
    routes[shortio(slug)] = () => redirect(301, DEST, true);
    routes[viaUrl(slug)] = () => redirect(301, DEST);
  }
  Object.assign(routes, over.routes);
  const fake = fakeFetch(routes);
  const inits: (RequestInit | undefined)[] = [];
  const deps = over.deps ?? testDeps({ env });
  deps.fetch = (input, init) => {
    inits.push(init);
    return fake.fetch(input, init);
  };
  return { deps, calls: fake.calls, inits };
}

const archivePath = (deps: TestDeps, ...parts: string[]) =>
  join(deps.cwd, 'slingshot-archive', ...parts);

function readArchive(deps: TestDeps, ...parts: string[]): Json {
  return JSON.parse(readFileSync(archivePath(deps, ...parts), 'utf8'));
}

function writeArchive(deps: TestDeps, parts: string[], value: unknown): void {
  const file = archivePath(deps, ...parts);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, JSON.stringify(value));
}

const via = ['--domain', 'aconn.me', '--via', VIA];
const live = ['--domain', 'aconn.me', '--live'];
const probes = (calls: RecordedCall[]) =>
  calls.filter((c) => !c.url.startsWith(API) && !c.url.startsWith(SHORTIO_API_ORIGIN));

describe('verify --via', () => {
  it('passes when status and Location are equal on every imported slug', async () => {
    const { deps, calls, inits } = setup();
    expect(await verify(via, deps)).toBe(0);
    expect(deps.stdout).toEqual(['aconn.me: 3 slugs checked, 0 mismatches.']);
    const sent = probes(calls);
    expect(sent).toHaveLength(6);
    expect(sent.map((c) => c.url)).not.toContain('https://aconn.me/own');
    expect(sent.map((c) => c.url)).not.toContain(`https://${VIA}/own`);
    const probeInits = inits.filter((i) => i?.redirect !== undefined);
    expect(probeInits).toHaveLength(6);
    for (const init of probeInits) {
      expect(init?.redirect).toBe('manual');
      expect(init?.method).toBe('GET');
      expect(init?.signal).toBeInstanceOf(AbortSignal);
    }
    for (const call of sent) {
      expect(call.headers.get('user-agent')).toMatch(/^SlingshotVerifyBot\//);
      const viaCall = call.url.startsWith(`https://${VIA}/`);
      expect(call.headers.get('x-slingshot-host')).toBe(viaCall ? 'aconn.me' : null);
    }
    expect(readArchive(deps, 'aconn.me', 'verify-expected.json')).toEqual({
      version: 1,
      domain: 'aconn.me',
      recordedAt: '2026-12-12T00:00:00.000Z',
      expected: {
        a: { status: 301, location: DEST },
        b: { status: 301, location: DEST },
        c: { status: 301, location: DEST },
      },
    });
    expect(readArchive(deps, 'aconn.me', 'verify-report-via.json')).toEqual({
      version: 1,
      domain: 'aconn.me',
      mode: 'via',
      checkedAt: '2026-12-12T00:00:00.000Z',
      checked: 3,
      mismatches: [],
      reordered: [],
      trackingPages: [],
    });
  });

  it('paces the slugs and never prints the token', async () => {
    const { deps } = setup();
    await verify([...via, '--interval-ms', '250'], deps);
    expect(deps.sleeps).toEqual([250, 250]);
    const files = ['verify-expected.json', 'verify-report-via.json'].map((f) =>
      readFileSync(archivePath(deps, 'aconn.me', f), 'utf8'),
    );
    expect([...deps.stdout, ...deps.stderr, ...files].join('\n')).not.toContain('slt_secret_value');
  });

  it('sends the punycode hostname in the header and encodes the slug', async () => {
    const deps = testDeps({ env });
    const links = [apiLink('a b')];
    const routes = {
      'GET https://xn--bcher-kva.example/a%20b': () => redirect(301, DEST),
      [`GET https://${VIA}/a%20b`]: () => redirect(301, DEST),
      [`GET ${API}/api/links?domain=xn--bcher-kva.example&limit=200`]: jsonReply(200, {
        links: links.map((l) => ({ ...l, domain: 'xn--bcher-kva.example' })),
        nextCursor: null,
      }),
      [shortioDomains]: jsonReply(200, [shortioDomain({ hostname: 'xn--bcher-kva.example' })]),
    };
    const { deps: d, calls } = setup({ deps, links, routes, shortio: onShortio('a b') });
    expect(await verify(['--domain', 'Bücher.example', '--via', VIA], d)).toBe(0);
    const viaCall = calls.find((c) => c.url === `https://${VIA}/a%20b`);
    expect(viaCall?.headers.get('x-slingshot-host')).toBe('xn--bcher-kva.example');
  });

  it('fails when the status differs', async () => {
    const { deps } = setup({ routes: { [viaUrl('b')]: () => redirect(302, DEST) } });
    expect(await verify(via, deps)).toBe(1);
    expect(deps.stdout).toEqual([
      `MISMATCH b: short.io 301 ${DEST} | slingshot 302 ${DEST}`,
      'aconn.me: 3 slugs checked, 1 mismatch.',
    ]);
    const report = readArchive(deps, 'aconn.me', 'verify-report-via.json');
    expect(report.mismatches).toEqual([
      {
        slug: 'b',
        expected: { status: 301, location: DEST },
        actual: { status: 302, location: DEST },
        hint: null,
      },
    ]);
  });

  it('accepts a different query order and counts it', async () => {
    const { deps } = setup({
      routes: {
        [shortio('a')]: () => redirect(301, 'https://www.example.com/?a=1&b=2'),
        [viaUrl('a')]: () => redirect(301, 'https://www.example.com/?b=2&a=1'),
      },
    });
    expect(await verify(via, deps)).toBe(0);
    expect(deps.stdout).toEqual([
      '1 slug matches with its query parameters in a different order.',
      'aconn.me: 3 slugs checked, 0 mismatches.',
    ]);
    const report = readArchive(deps, 'aconn.me', 'verify-report-via.json');
    expect(report.reordered).toEqual(['a']);
    expect(report.trackingPages).toEqual([]);
  });

  it('compares a tracking page by its refresh URL', async () => {
    const { deps } = setup({ routes: { [shortio('a')]: () => html(refreshTo(DEST)) } });
    expect(await verify(via, deps)).toBe(0);
    expect(deps.stdout).toEqual([
      '1 slug matches through a short.io tracking page; its redirect status could not be checked.',
      'aconn.me: 3 slugs checked, 0 mismatches.',
    ]);
    expect(readArchive(deps, 'aconn.me', 'verify-report-via.json').trackingPages).toEqual(['a']);
    expect(readArchive(deps, 'aconn.me', 'verify-expected.json').expected.a).toEqual({
      status: 200,
      location: DEST,
      metaRefresh: true,
    });
  });

  it('warns about a tracking integration before the first probe', async () => {
    const { deps, calls } = setup({
      routes: { [shortioDomains]: jsonReply(200, [shortioDomain({ integrationGA: 'G-1' })]) },
    });
    let probesBefore = -1;
    const err = deps.err;
    deps.err = (line) => {
      probesBefore = probes(calls).length;
      err(line);
    };
    expect(await verify(via, deps)).toBe(0);
    expect(deps.stderr).toEqual([`aconn.me: ${TRACKING_WARNING}`]);
    expect(probesBefore).toBe(0);
  });

  it('counts several accepted slugs in the plural', async () => {
    const query = (q: string) => `https://www.example.com/?${q}`;
    const routes: Record<string, Reply> = {};
    for (const slug of ['a', 'b']) {
      routes[shortio(slug)] = () => html(refreshTo(query('a=1&b=2')));
      routes[viaUrl(slug)] = () => redirect(302, query('b=2&a=1'));
    }
    const { deps } = setup({ routes });
    expect(await verify(via, deps)).toBe(0);
    expect(deps.stdout.slice(0, 2)).toEqual([
      '2 slugs match with their query parameters in a different order.',
      '2 slugs match through a short.io tracking page; their redirect status could not be checked.',
    ]);
  });

  it('shows a tracking page in a mismatch', async () => {
    const { deps } = setup({
      routes: {
        [shortio('a')]: () => html(refreshTo(DEST)),
        [viaUrl('a')]: () => redirect(404, null),
      },
    });
    expect(await verify(via, deps)).toBe(1);
    expect(deps.stdout[0]).toBe(
      `MISMATCH a: short.io 200 ${DEST} (meta refresh) | slingshot 404 - (Location missing on one side)`,
    );
  });

  it('counts no slug without an imported link as accepted', async () => {
    const { deps } = setup({
      shortio: onShortio('a', 'b', 'c', 'd'),
      routes: { [shortio('d')]: () => html(refreshTo(DEST)) },
    });
    expect(await verify(via, deps)).toBe(1);
    expect(readArchive(deps, 'aconn.me', 'verify-report-via.json').trackingPages).toEqual([]);
  });

  it('fails on different percent-encoding and says so', async () => {
    const { deps } = setup({
      routes: {
        [shortio('a')]: () => redirect(301, 'https://www.example.com/a%20b'),
        [viaUrl('a')]: () => redirect(301, 'https://www.example.com/a b'),
      },
    });
    expect(await verify(via, deps)).toBe(1);
    expect(deps.stdout[0]).toContain('(same URL with different percent-encoding)');
  });

  it('fails when Location is missing on one side', async () => {
    const { deps } = setup({ routes: { [viaUrl('c')]: () => redirect(301, null) } });
    expect(await verify(via, deps)).toBe(1);
    expect(deps.stdout[0]).toBe(
      `MISMATCH c: short.io 301 ${DEST} | slingshot 301 - (Location missing on one side)`,
    );
  });

  it('treats a probe that throws as a mismatch without printing the cause', async () => {
    const { deps } = setup({
      routes: {
        [viaUrl('b')]: () => {
          throw new TypeError('fetch failed', { cause: new Error('secret-cause') });
        },
      },
    });
    expect(await verify(via, deps)).toBe(1);
    expect(deps.stdout[0]).toBe(
      `MISMATCH b: short.io 301 ${DEST} | slingshot error (request failed)`,
    );
    expect(JSON.stringify([deps.stdout, deps.stderr])).not.toContain('secret-cause');
    const report = readArchive(deps, 'aconn.me', 'verify-report-via.json');
    expect(report.mismatches[0].actual).toEqual({ error: 'request failed' });
  });

  it('records an error from short.io and fails on it', async () => {
    const { deps } = setup({
      routes: {
        [shortio('a')]: () => {
          throw new DOMException('slow', 'TimeoutError');
        },
      },
    });
    expect(await verify(via, deps)).toBe(1);
    expect(deps.stdout[0]).toBe(
      `MISMATCH a: short.io error (timed out) | slingshot 301 ${DEST}`,
    );
    expect(readArchive(deps, 'aconn.me', 'verify-expected.json').expected.a).toEqual({
      error: 'timed out',
    });
  });

  it('keeps a slug named __proto__ in the record', async () => {
    const links = [apiLink('__proto__'), apiLink('a')];
    const routes = {
      'GET https://aconn.me/__proto__': () => redirect(301, DEST),
      'GET https://verify.example.net/__proto__': () => redirect(301, DEST),
    };
    const { deps } = setup({ links, routes, shortio: onShortio('__proto__', 'a') });
    expect(await verify(via, deps)).toBe(0);
    const text = readFileSync(archivePath(deps, 'aconn.me', 'verify-expected.json'), 'utf8');
    expect(Object.keys(JSON.parse(text).expected)).toEqual(['__proto__', 'a']);
    const again = setup({ links, routes, deps: testDeps({ env, cwd: deps.cwd }) });
    expect(await verify(live, again.deps)).toBe(0);
    expect(again.deps.stdout).toEqual(['aconn.me: 2 slugs checked, 0 mismatches.']);
  });

  it('copies an earlier record to verify-expected.previous.json before replacing it', async () => {
    const first = setup({ routes: { [shortio('a')]: () => redirect(301, 'https://old.example/') } });
    await verify(via, first.deps);
    const old = readArchive(first.deps, 'aconn.me', 'verify-expected.json');
    const second = setup({ deps: testDeps({ env, cwd: first.deps.cwd, now: () => new Date('2026-12-13T00:00:00.000Z') }) });
    await verify(via, second.deps);
    expect(readArchive(second.deps, 'aconn.me', 'verify-expected.previous.json')).toEqual(old);
    expect(readArchive(second.deps, 'aconn.me', 'verify-expected.json').recordedAt).toBe('2026-12-13T00:00:00.000Z');
  });

  it('writes no previous copy on the first recording', async () => {
    const { deps } = setup();
    await verify(via, deps);
    expect(existsSync(archivePath(deps, 'aconn.me', 'verify-expected.previous.json'))).toBe(false);
  });

  const limited = () => new Response('slow down', { status: 429 });
  const broken = () => Promise.reject(new TypeError('x'));
  const exists = (deps: TestDeps, file: string) => existsSync(archivePath(deps, 'aconn.me', file));

  it.each([
    ['short.io', shortio, 'aconn.me'],
    ['Slingshot', viaUrl, VIA],
  ])('stops after 3 slugs in a row that %s rate-limits, and writes nothing', async (_n, url, host) => {
    const routes = Object.fromEntries(['a', 'b', 'c'].map((slug) => [url(slug), limited]));
    const { deps } = setup({ routes });
    const error = await verify(via, deps).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RateLimitedError);
    expect(error).toMatchObject({ host, status: 429, attempts: 4 });
    expect(exists(deps, 'verify-expected.json')).toBe(false);
    expect(exists(deps, 'verify-report-via.json')).toBe(false);

    const again = setup({ routes });
    expect(await main(['verify', ...via], again.deps)).toBe(3);
  });

  it('counts only consecutive limited slugs', async () => {
    const slugs = ['a', 'b', 'c', 'd', 'e'];
    const { deps } = setup({
      links: slugs.map((slug) => apiLink(slug)),
      shortio: onShortio(...slugs),
      routes: {
        ...Object.fromEntries(['a', 'b', 'd', 'e'].map((slug) => [shortio(slug), limited])),
        [viaUrl('e')]: () => redirect(301, DEST),
      },
    });
    expect(await verify(via, deps)).toBe(1);
    expect(deps.stdout.at(-1)).toBe('aconn.me: 5 slugs checked, 4 mismatches.');
  });

  it('keeps the earlier recording when most answers are unusable', async () => {
    const { deps } = setup({ routes: { [shortio('a')]: broken, [shortio('b')]: broken } });
    const earlier = { version: 1, domain: 'aconn.me', expected: {} };
    writeArchive(deps, ['aconn.me', 'verify-expected.json'], earlier);
    expect(await verify(via, deps)).toBe(1);
    expect(readArchive(deps, 'aconn.me', 'verify-expected.json')).toEqual(earlier);
    expect(exists(deps, 'verify-expected.previous.json')).toBe(false);
    expect(exists(deps, 'verify-report-via.json')).toBe(true);
    expect(deps.stderr).toEqual([
      '2 of 3 short.io answers are unusable, so they were not recorded. Each mismatch names its reason.',
    ]);
  });

  it('suggests a larger interval only when short.io rate-limited a slug', async () => {
    const { deps } = setup({ routes: { [shortio('a')]: limited, [shortio('b')]: broken } });
    expect(await verify(via, deps)).toBe(1);
    expect(deps.stderr.at(-1)).toBe(
      '2 of 3 short.io answers are unusable, so they were not recorded. Each mismatch names its reason. Raise --interval-ms and run verify --via again.',
    );
  });

  it('records when exactly half of the answers are unusable', async () => {
    const slugs = ['a', 'b', 'c', 'd'];
    const { deps } = setup({
      links: slugs.map((slug) => apiLink(slug)),
      shortio: onShortio(...slugs),
      routes: { [shortio('a')]: broken, [shortio('b')]: broken },
    });
    expect(await verify(via, deps)).toBe(1);
    expect(Object.keys(readArchive(deps, 'aconn.me', 'verify-expected.json').expected)).toEqual(slugs);
    expect(deps.stderr).toEqual([]);
  });

  it('refuses after a live run, and records nothing', async () => {
    const { deps, calls } = setup();
    writeArchive(deps, ['aconn.me', 'verify-report-live.json'], { version: 1, mode: 'live' });
    expect(await main(['verify', ...via], deps)).toBe(2);
    const file = archivePath(deps, 'aconn.me', 'verify-report-live.json');
    expect(deps.stderr[0]).toContain("short.io's answers can't be recorded after cutover");
    expect(deps.stderr[0]).toContain(`delete ${file} to record them again on purpose`);
    expect(calls).toEqual([]);
    expect(existsSync(archivePath(deps, 'aconn.me', 'verify-expected.json'))).toBe(false);
  });

  it('keeps the via report when a live run follows', async () => {
    const { deps } = setup();
    await verify(via, deps);
    const viaReport = readArchive(deps, 'aconn.me', 'verify-report-via.json');
    await verify(live, deps);
    expect(readArchive(deps, 'aconn.me', 'verify-report-via.json')).toEqual(viaReport);
    expect(existsSync(archivePath(deps, 'aconn.me', 'verify-report-live.json'))).toBe(true);
  });

  it('fails when the domain has no imported links', async () => {
    const { deps } = setup({ links: [apiLink('own', { source: 'created', shortioId: null })] });
    expect(await verify(via, deps)).toBe(1);
    expect(deps.stderr).toEqual(['No imported links on aconn.me. Run import-links first.']);
    expect(existsSync(archivePath(deps, 'aconn.me', 'verify-expected.json'))).toBe(false);
  });

  it('probes a short.io slug that the import skipped and reports it', async () => {
    const { deps, calls } = setup({
      shortio: onShortio('a', 'b', 'c', 'skip'),
      routes: {
        [shortio('skip')]: () => redirect(302, 'https://www.example.com/skip'),
        [viaUrl('skip')]: () => redirect(404, null),
      },
    });
    expect(await verify(via, deps)).toBe(1);
    expect(deps.stdout).toEqual([
      'MISMATCH skip: short.io 302 https://www.example.com/skip | slingshot 404 - (no imported Slingshot link)',
      'aconn.me: 4 slugs checked, 1 mismatch.',
    ]);
    const sent = probes(calls).map((c) => c.url);
    expect(sent).toContain('https://aconn.me/skip');
    expect(sent).toContain(`https://${VIA}/skip`);
    const listing = calls.filter((c) => c.url.startsWith(SHORTIO_API_ORIGIN));
    expect(listing.every((c) => c.method === 'GET')).toBe(true);
    expect(listing[0]?.headers.get('authorization')).toBe('k_secret');
    const report = readArchive(deps, 'aconn.me', 'verify-report-via.json');
    expect(report.checked).toBe(4);
    expect(report.mismatches).toEqual([
      {
        slug: 'skip',
        expected: { status: 302, location: 'https://www.example.com/skip' },
        actual: { status: 404, location: null },
        hint: 'no imported Slingshot link',
      },
    ]);
  });

  it('records a link created on short.io after the import, so --live checks it too', async () => {
    const first = setup({
      shortio: onShortio('a', 'b', 'c', 'late'),
      routes: {
        [shortio('late')]: () => redirect(301, 'https://www.example.com/late'),
        [viaUrl('late')]: () => redirect(404, null),
      },
    });
    expect(await verify(via, first.deps)).toBe(1);
    expect(first.deps.stdout[0]).toBe(
      'MISMATCH late: short.io 301 https://www.example.com/late | slingshot 404 - (no imported Slingshot link)',
    );
    expect(readArchive(first.deps, 'aconn.me', 'verify-expected.json').expected).toEqual({
      a: { status: 301, location: DEST },
      b: { status: 301, location: DEST },
      c: { status: 301, location: DEST },
      late: { status: 301, location: 'https://www.example.com/late' },
    });
    // after cutover the domain answers from Slingshot, which lacks it
    const after = setup({
      deps: testDeps({ env: noKey, cwd: first.deps.cwd }),
      routes: { [shortio('late')]: () => redirect(404, null) },
    });
    expect(await verify(live, after.deps)).toBe(1);
    expect(after.deps.stdout).toEqual([
      'MISMATCH late: short.io 301 https://www.example.com/late | slingshot 404 - (Location missing on one side)',
      'aconn.me: 4 slugs checked, 1 mismatch.',
    ]);
    expect(after.calls.some((c) => c.url.startsWith(SHORTIO_API_ORIGIN))).toBe(false);
  });

  it('reports a short.io slug held by a manual Slingshot link, even when the answers agree', async () => {
    const { deps, calls } = setup({ shortio: onShortio('a', 'b', 'c', 'own') });
    expect(await verify(via, deps)).toBe(1);
    expect(deps.stdout).toEqual([
      `MISMATCH own: short.io 301 ${DEST} | slingshot 301 ${DEST} (no imported Slingshot link)`,
      'aconn.me: 4 slugs checked, 1 mismatch.',
    ]);
    expect(probes(calls).map((c) => c.url)).toContain(`https://${VIA}/own`);
    expect(readArchive(deps, 'aconn.me', 'verify-expected.json').expected.own).toEqual({
      status: 301,
      location: DEST,
    });
  });

  it('still checks an imported slug that short.io no longer lists', async () => {
    const { deps, calls } = setup({ shortio: onShortio('a', 'b') });
    expect(await verify(via, deps)).toBe(0);
    expect(probes(calls).map((c) => c.url)).toContain('https://aconn.me/c');
    expect(deps.stdout).toEqual(['aconn.me: 3 slugs checked, 0 mismatches.']);
  });

  it('reports short.io links it could not parse or that have no slug, and exits 1', async () => {
    const { deps } = setup({
      shortio: [...onShortio('a', 'b', 'c'), { junk: 1 }, shortioLink({ idString: 'lnk_n', path: null })],
    });
    expect(await verify(via, deps)).toBe(1);
    expect(deps.stdout).toEqual([
      '1 short.io link could not be parsed.',
      '1 short.io link has no slug and could not be checked.',
      'aconn.me: 3 slugs checked, 0 mismatches.',
    ]);
  });

  it('says links when several could not be parsed or have no slug', async () => {
    const { deps } = setup({
      shortio: [
        ...onShortio('a', 'b', 'c'),
        { junk: 1 },
        { junk: 2 },
        shortioLink({ idString: 'lnk_n', path: null }),
        shortioLink({ idString: 'lnk_m', path: null }),
      ],
    });
    expect(await verify(via, deps)).toBe(1);
    expect(deps.stdout.slice(0, 2)).toEqual([
      '2 short.io links could not be parsed.',
      '2 short.io links have no slug and could not be checked.',
    ]);
  });

  it('needs SHORT_IO_API_KEY and sends nothing without it', async () => {
    const { deps, calls } = setup({ deps: testDeps({ env: noKey }) });
    expect(await main(['verify', ...via], deps)).toBe(2);
    expect(deps.stderr[0]).toBe('Set SHORT_IO_API_KEY in the environment.');
    expect(calls).toEqual([]);
  });

  it('exits 2 when short.io has no such domain', async () => {
    const { deps } = setup({
      routes: { [shortioDomains]: jsonReply(200, [shortioDomain({ hostname: 'other.example' })]) },
    });
    expect(await main(['verify', ...via], deps)).toBe(2);
    expect(deps.stderr[0]).toBe('short.io has no domain aconn.me.');
    expect(existsSync(archivePath(deps, 'aconn.me', 'verify-expected.json'))).toBe(false);
  });

  it('exits 2 when the domain may be one short.io could not parse', async () => {
    const { deps } = setup({
      routes: { [shortioDomains]: jsonReply(200, [{ id: -1, hostname: 'aconn.me' }]) },
    });
    expect(await main(['verify', ...via], deps)).toBe(2);
    expect(deps.stderr[0]).toBe('aconn.me may be one of the 1 domain that could not be parsed.');
  });

  it('never prints the short.io key', async () => {
    const { deps } = setup({
      shortio: onShortio('a', 'b', 'c', 'skip'),
      routes: { [viaUrl('skip')]: () => redirect(404, null) },
    });
    await verify(via, deps);
    const files = ['verify-expected.json', 'verify-report-via.json'].map((f) =>
      readFileSync(archivePath(deps, 'aconn.me', f), 'utf8'),
    );
    expect([...deps.stdout, ...deps.stderr, ...files].join('\n')).not.toContain('k_secret');
  });

  it('writes under --archive-dir', async () => {
    const { deps } = setup();
    expect(await verify([...via, '--archive-dir', 'elsewhere'], deps)).toBe(0);
    expect(existsSync(join(deps.cwd, 'elsewhere', 'aconn.me', 'verify-expected.json'))).toBe(true);
  });
});

describe('verify --live', () => {
  const recorded = {
    version: 1,
    domain: 'aconn.me',
    recordedAt: '2026-12-11T00:00:00.000Z',
    expected: {
      a: { status: 301, location: DEST },
      b: { status: 301, location: DEST },
      c: { status: 301, location: DEST },
    },
  };

  function liveSetup(over: Init & { expected?: unknown } = {}) {
    const s = setup(over);
    if (over.expected !== null) {
      writeArchive(s.deps, ['aconn.me', 'verify-expected.json'], over.expected ?? recorded);
    }
    return s;
  }

  it('passes when the live answers equal the recorded ones', async () => {
    const { deps, calls } = liveSetup();
    expect(await verify(live, deps)).toBe(0);
    expect(deps.stdout).toEqual(['aconn.me: 3 slugs checked, 0 mismatches.']);
    expect(probes(calls).map((c) => c.url)).toEqual([
      'https://aconn.me/a',
      'https://aconn.me/b',
      'https://aconn.me/c',
    ]);
    expect(probes(calls).every((c) => c.headers.get('x-slingshot-host') === null)).toBe(true);
    expect(readArchive(deps, 'aconn.me', 'verify-report-live.json').mode).toBe('live');
  });

  const trackedExpected = {
    ...recorded,
    expected: { ...recorded.expected, a: { status: 200, location: DEST, metaRefresh: true } },
  };

  it('accepts a recorded tracking page', async () => {
    const { deps } = liveSetup({ expected: trackedExpected });
    expect(await verify(live, deps)).toBe(0);
    expect(readArchive(deps, 'aconn.me', 'verify-report-live.json').trackingPages).toEqual(['a']);
  });

  it('does not read a page body from the live domain', async () => {
    const { deps } = liveSetup({
      expected: trackedExpected,
      routes: { [shortio('a')]: () => html(refreshTo(DEST)) },
    });
    expect(await verify(live, deps)).toBe(1);
  });

  it('fails when a live answer changed', async () => {
    const { deps } = liveSetup({ routes: { [shortio('c')]: () => redirect(302, DEST) } });
    expect(await verify(live, deps)).toBe(1);
    expect(deps.stdout[0]).toBe(`MISMATCH c: short.io 301 ${DEST} | slingshot 302 ${DEST}`);
  });

  it('exits 2 without a recorded file', async () => {
    const { deps, calls } = liveSetup({ expected: null });
    expect(await main(['verify', ...live], deps)).toBe(2);
    expect(deps.stderr[0]).toBe('Run verify --via first, before cutover.');
    expect(probes(calls)).toEqual([]);
  });

  it('reports a slug imported after the recording as not recorded', async () => {
    const { deps, calls } = liveSetup({ links: [...imported, apiLink('d')] });
    expect(await verify(live, deps)).toBe(1);
    expect(deps.stdout).toEqual([
      'MISMATCH d: not recorded before cutover; check it by hand against short.io',
      'aconn.me: 4 slugs checked, 1 mismatch.',
    ]);
    expect(probes(calls).map((c) => c.url)).not.toContain('https://aconn.me/d');
    const report = readArchive(deps, 'aconn.me', 'verify-report-live.json');
    expect(report.mismatches).toEqual([
      { slug: 'd', expected: null, actual: null, hint: 'not recorded' },
    ]);
  });

  it('checks a recorded slug that is no longer listed', async () => {
    const { deps, calls } = liveSetup({ links: [apiLink('a'), apiLink('b')] });
    expect(await verify(live, deps)).toBe(0);
    expect(probes(calls)).toHaveLength(3);
  });

  it('compares against a recorded error as a mismatch', async () => {
    const expected = { ...recorded, expected: { ...recorded.expected, a: { error: 'timed out' } } };
    const { deps } = liveSetup({ expected });
    expect(await verify(live, deps)).toBe(1);
    expect(deps.stdout[0]).toBe(`MISMATCH a: short.io error (timed out) | slingshot 301 ${DEST}`);
  });

  it.each([
    ['another domain', { ...recorded, domain: 'other.example' }],
    ['an unknown version', { ...recorded, version: 2 }],
    ['no answers', { ...recorded, expected: [] }],
    ['a malformed answer', { ...recorded, expected: { a: { status: '301' } } }],
    ['an answer that is not an object', { ...recorded, expected: { a: 301 } }],
    ['a malformed location', { ...recorded, expected: { a: { status: 301, location: 5 } } }],
    ['not an object', 'text'],
  ])('rejects a recorded file with %s', async (_name, expected) => {
    const { deps } = liveSetup({ expected });
    expect(await main(['verify', ...live], deps)).toBe(1);
    expect(deps.stderr[0]).toContain('verify-expected.json is not a verify record for aconn.me.');
  });
});

describe('verify usage', () => {
  it.each([
    ['both', ['--domain', 'aconn.me', '--via', VIA, '--live']],
    ['neither', ['--domain', 'aconn.me']],
  ])('exits 2 with %s of --via and --live', async (_name, args) => {
    const { deps, calls } = setup();
    expect(await main(['verify', ...args], deps)).toBe(2);
    expect(deps.stderr[0]).toBe('Pass exactly one of --via <hostname>, --live or --discovery.');
    expect(calls).toEqual([]);
  });

  it('exits 2 when --via is the domain itself', async () => {
    const { deps } = setup();
    expect(await main(['verify', '--domain', 'aconn.me', '--via', 'ACONN.me.'], deps)).toBe(2);
    expect(deps.stderr[0]).toBe('--via must be the verify hostname, not the domain itself.');
  });

  it('exits 2 without --domain', async () => {
    const { deps } = setup();
    expect(await main(['verify', '--live'], deps)).toBe(2);
    expect(deps.stderr[0]).toBe('Pass --domain <hostname>.');
  });

  it.each(['abc', '-1', '1.5'])('rejects --interval-ms %s', async (value) => {
    const { deps } = setup();
    expect(await main(['verify', ...via, '--interval-ms', value], deps)).toBe(2);
    expect(deps.stderr[0]).toContain('--interval-ms');
  });

  it('is registered and listed in the usage', () => {
    expect(Object.keys(COMMANDS)).toContain('verify');
    expect(USAGE).toContain('verify');
  });
});

describe('probeUrl', () => {
  it('uses a user agent that names the version and a 15 second timeout', async () => {
    expect(VERIFY_USER_AGENT).toBe(
      `SlingshotVerifyBot/${VERSION} (+https://github.com/andrewconnell/slingshot)`,
    );
    expect(VERIFY_TIMEOUT_MS).toBe(15000);
  });

  it('keeps the answer when cancelling the body fails', async () => {
    const res = new Response('x', { status: 301, headers: { location: '/y' } });
    Object.defineProperty(res, 'body', {
      value: { cancel: () => Promise.reject(new Error('cancel failed')) },
    });
    const deps = testDeps({ fetch: () => Promise.resolve(res) });
    expect(await probeUrl(deps, 'https://aconn.me/a')).toEqual({ status: 301, location: '/y' });
  });

  it('cancels the body and reads status and Location', async () => {
    let cancelled = false;
    const body = new ReadableStream({
      cancel() {
        cancelled = true;
      },
    });
    const deps = testDeps({
      fetch: () =>
        Promise.resolve(new Response(body, { status: 307, headers: { location: '/x' } })),
    });
    expect(await probeUrl(deps, 'https://aconn.me/a')).toEqual({ status: 307, location: '/x' });
    expect(cancelled).toBe(true);
  });

  it('reports an abort as timed out and anything else as failed', async () => {
    const fail = (error: unknown) =>
      probeUrl(testDeps({ fetch: () => Promise.reject(error) }), 'https://aconn.me/a');
    expect(await fail(new DOMException('x', 'TimeoutError'))).toEqual({ error: 'timed out' });
    expect(await fail(new DOMException('x', 'AbortError'))).toEqual({ error: 'timed out' });
    expect(await fail(new TypeError('x'))).toEqual({ error: 'request failed' });
    expect(await fail('boom')).toEqual({ error: 'request failed' });
  });

  const URL_A = 'https://aconn.me/a';
  const probe = (reply: Reply | Reply[], readRefresh = true) => {
    const fake = fakeFetch({ [`GET ${URL_A}`]: reply });
    const deps = testDeps({ fetch: fake.fetch });
    return { deps, calls: fake.calls, run: () => probeUrl(deps, URL_A, { readRefresh }) };
  };

  it('reads the refresh URL of a 200 page when asked', async () => {
    const page = () => html(refreshTo(`${DEST}?a=1&b=2`));
    expect(await probe(page).run()).toEqual({
      status: 200,
      location: `${DEST}?a=1&b=2`,
      metaRefresh: true,
    });
    expect(await probe(page, false).run()).toEqual({ status: 200, location: null });
  });

  it.each([
    ['a page without the tag', () => html('<title>x</title>')],
    [
      'an answer that is not HTML',
      () =>
        new Response(refreshTo(DEST), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    ],
    [
      'a tag past the size limit',
      () => html(`<style>${' '.repeat(PAGE_LIMIT_BYTES)}</style>${refreshTo(DEST)}`),
    ],
  ])('reports %s as an unrecognized 200', async (_name, reply) => {
    expect(await probe(reply).run()).toEqual({ error: UNRECOGNIZED_PAGE });
  });

  it('finds no redirect in a 200 without a body or a content type', async () => {
    const replies = [
      () => new Response(null, { status: 200, headers: HTML }),
      () => new Response(null, { status: 200 }),
    ];
    for (const reply of replies) {
      expect(await probe(reply).run()).toEqual({ error: UNRECOGNIZED_PAGE });
    }
  });

  it('keeps the refresh URL when cancelling an oversized page fails', async () => {
    let cancels = 0;
    const page = new TextEncoder().encode(
      refreshTo(DEST) + ' '.repeat(PAGE_LIMIT_BYTES),
    );
    const reply = () =>
      new Response(
        new ReadableStream({
          start: (controller) => controller.enqueue(page),
          cancel: () => {
            cancels += 1;
            throw new Error('will not close');
          },
        }),
        { status: 200, headers: HTML },
      );
    expect(await probe(reply).run()).toEqual({
      status: 200,
      location: DEST,
      metaRefresh: true,
    });
    expect(cancels).toBe(1);
  });

  it('reports a page body that breaks', async () => {
    const broken = (error: unknown) => probe(brokenBodyReply(200, error, HTML)).run();
    expect(await broken(new TypeError('x'))).toEqual({ error: 'request failed' });
    expect(await broken(new DOMException('x', 'TimeoutError'))).toEqual({ error: 'timed out' });
  });

  it('honors Retry-After on a 429', async () => {
    const { deps, run } = probe([
      new Response('slow down', { status: 429, headers: { 'retry-after': '7' } }),
      redirect(301, DEST),
    ]);
    expect(await run()).toEqual({ status: 301, location: DEST });
    expect(deps.sleeps).toEqual([7000]);
    expect(deps.stderr).toEqual(['aconn.me answered 429; waiting 7 s.']);
  });

  it('backs off and gives up after 4 attempts', async () => {
    const { deps, calls, run } = probe(() => new Response('slow down', { status: 429 }));
    expect(await run()).toEqual({ error: RATE_LIMITED });
    expect(calls).toHaveLength(4);
    expect(deps.sleeps).toEqual([30000, 60000, 120000]);
  });
});

describe('compareObserved', () => {
  const ok = (status: number, location: string | null): Observed => ({ status, location });

  it('matches only equal status and equal Location strings', () => {
    expect(compareObserved(ok(301, DEST), ok(301, DEST))).toEqual({ match: true, hint: null, accepted: [] });
    expect(compareObserved(ok(404, null), ok(404, null))).toEqual({ match: true, hint: null, accepted: [] });
    expect(compareObserved(ok(301, DEST), ok(302, DEST))).toEqual({ match: false, hint: null, accepted: [] });
    expect(compareObserved(ok(301, DEST), ok(301, `${DEST}x`))).toEqual({
      match: false,
      hint: null,
      accepted: [],
    });
    expect(compareObserved(ok(301, DEST), ok(301, null)).hint).toBe('Location missing on one side');
    expect(compareObserved(ok(301, null), ok(301, DEST)).hint).toBe('Location missing on one side');
  });

  it('never matches an error, not even two equal ones', () => {
    const err: Observed = { error: 'request failed' };
    expect(compareObserved(err, err)).toEqual({ match: false, hint: null, accepted: [] });
    expect(compareObserved(err, ok(301, DEST))).toEqual({ match: false, hint: null, accepted: [] });
    expect(compareObserved(ok(301, DEST), err)).toEqual({ match: false, hint: null, accepted: [] });
  });

  it('accepts reordered parameters', () => {
    expect(compareObserved(ok(301, '/p?a=1&b=2#x'), ok(301, '/p?b=2&a=1#x'))).toEqual({
      match: true,
      hint: null,
      accepted: ['reordered'],
    });
    expect(compareObserved(ok(301, '/p?a=1&b=2&a=3'), ok(301, '/p?b=2&a=1&a=3')).match).toBe(true);
  });

  it.each([
    ['/p?a=1&a=2', '/p?a=2&a=1'],
    ['/p?a=1&b=2', '/p?a=2&b=1'],
    ['/p?a=1&b=2', '/q?b=2&a=1'],
    ['/p?a=1&b=2#x', '/p?b=2&a=1#y'],
    ['/p?a=x%20y&b=2', '/p?b=2&a=x+y'],
    ['/p?a=1&b=2', '/p?b=2&a=1&a=1'],
    ['/p#f?a=1&b=2', '/p#f?b=2&a=1'],
  ])('does not accept %s against %s', (a, b) => {
    expect(compareObserved(ok(301, a), ok(301, b))).toMatchObject({ match: false, accepted: [] });
  });

  it('does not accept reordered parameters with another status', () => {
    expect(compareObserved(ok(301, '/p?a=1&b=2'), ok(302, '/p?b=2&a=1'))).toMatchObject({
      match: false,
      accepted: [],
    });
  });

  const meta = (location: string): Observed => ({ status: 200, location, metaRefresh: true });

  it.each([301, 302, 307, 308])('accepts a tracking page against a %i', (status) => {
    expect(compareObserved(meta(DEST), ok(status, DEST))).toEqual({
      match: true,
      hint: null,
      accepted: ['tracking-page'],
    });
  });

  it('accepts a tracking page with reordered parameters', () => {
    expect(compareObserved(meta('/p?a=1&b=2'), ok(302, '/p?b=2&a=1')).accepted).toEqual([
      'tracking-page',
      'reordered',
    ]);
  });

  it('rejects a tracking page unless the other side redirects to its URL', () => {
    for (const actual of [ok(404, null), ok(200, null), ok(303, DEST), ok(302, `${DEST}x`)]) {
      expect(compareObserved(meta(DEST), actual)).toMatchObject({ match: false, accepted: [] });
    }
  });

  it('hints at percent-encoding, and survives a malformed escape', () => {
    const enc = 'same URL with different percent-encoding';
    expect(compareObserved(ok(301, '/a%20b'), ok(301, '/a b')).hint).toBe(enc);
    expect(compareObserved(ok(301, '/a%zz'), ok(301, '/a b')).hint).toBeNull();
    expect(compareObserved(ok(301, '/a%20b'), ok(301, '/a%20c')).hint).toBeNull();
  });
});

describe('verify --via with root and catch-all links', () => {
  // Slingshot answers both from the domain's settings, always with 302
  const covered = (status: number) => ({
    shortio: onShortio('a', 'b', 'c', '', '*'),
    routes: Object.fromEntries(
      ['', '*'].flatMap((slug) => [
        [shortio(slug), () => redirect(status, DEST)],
        [viaUrl(slug), () => redirect(302, DEST)],
      ]),
    ),
  });

  it('passes them when the answers match', async () => {
    const { deps } = setup(covered(302));
    expect(await verify(via, deps)).toBe(0);
    expect(deps.stdout).toEqual(['aconn.me: 5 slugs checked, 0 mismatches.']);
  });

  it('reports them when the answers differ', async () => {
    const { deps } = setup(covered(301));
    expect(await verify(via, deps)).toBe(1);
    expect(deps.stdout).toContain(
      `MISMATCH *: short.io 301 ${DEST} | slingshot 302 ${DEST}`,
    );
    expect(deps.stdout).toContain(
      `MISMATCH (root): short.io 301 ${DEST} | slingshot 302 ${DEST}`,
    );
  });
});
