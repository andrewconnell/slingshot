import { describe, expect, it } from 'vitest';
import {
  analyzeSlug,
  buildInventory,
  trailingSlashTwins,
} from '../src/inventory/analyze.ts';
import { parseShortioDomain, parseShortioLink } from '../src/shortio/types.ts';
import { shortioDomain, shortioLink } from './fixtures/shortio.ts';

describe('analyzeSlug', () => {
  it.each([
    ['7YpFM7', [], null],
    ['a.b~c_d-e', [], null],
    ['a/b', ['multi-segment', 'invalid-slug', 'misrouted'], 'invalid'],
    ['abc/', ['trailing-slash', 'invalid-slug', 'misrouted'], 'link "abc"'],
    ['abc+', ['plus', 'invalid-slug', 'misrouted'], 'preview of "abc"'],
    ['abc+qr', ['plus', 'invalid-slug', 'misrouted'], 'qr of "abc"'],
    ['.hidden', ['leading-dot', 'invalid-slug', 'misrouted'], 'invalid'],
    ['café', ['non-ascii', 'invalid-slug', 'misrouted'], 'invalid'],
    ['a b', ['whitespace-or-control', 'invalid-slug', 'misrouted'], 'invalid'],
    [
      'a%20b',
      ['percent-encoded', 'invalid-slug', 'misrouted'],
      'invalid',
    ],
    ['a?b', ['invalid-slug', 'misrouted'], 'link "a"'],
    ['a'.repeat(129), ['invalid-slug', 'misrouted'], 'invalid'],
  ])('%s', (slug, findings, routesAs) => {
    expect(analyzeSlug(slug)).toEqual({ findings, routesAs });
  });

  it('describes every way parsePath can read a slug', () => {
    expect(analyzeSlug('').routesAs).toBe('root');
    expect(analyzeSlug('.well-known/x').routesAs).toBe('well-known');
  });

  it('flags a control character', () => {
    expect(analyzeSlug('a\u0001b').findings).toContain('whitespace-or-control');
  });
});

describe('trailingSlashTwins', () => {
  it('pairs x with x/', () => {
    expect(trailingSlashTwins(['a', 'a/', 'b'])).toEqual([['a', 'a/']]);
    expect(trailingSlashTwins(['a/', 'b'])).toEqual([]);
  });
});

function link(over: Record<string, unknown>) {
  const parsed = parseShortioLink(shortioLink(over));
  if (parsed === null) throw new Error('bad fixture');
  return parsed;
}

describe('buildInventory', () => {
  const domain = parseShortioDomain(shortioDomain({ caseSensitive: false }));
  if (domain === null) throw new Error('bad fixture');
  const targeting = new Map([
    ['lnk_geo', { countries: [{ country: 'US' }], regions: [] }],
    ['lnk_region', { countries: [], regions: [{ region: 'CA' }] }],
    ['lnk_1', { countries: [], regions: [] }],
  ]);

  it('lists only links with a finding', () => {
    const report = buildInventory(
      [
        {
          domain,
          links: [
            link({}),
            link({ idString: 'lnk_plus', path: 'abc+' }),
            link({ idString: 'lnk_geo', path: 'geo' }),
            link({ idString: 'lnk_region', path: 'reg' }),
            link({ idString: 'lnk_noslug', path: null }),
            link({ idString: 'lnk_pw', path: 'pw', hasPassword: true }),
          ],
          unparsed: 1,
          targeting,
        },
      ],
      new Date('2026-12-12T00:00:00.000Z'),
    );
    expect(report.version).toBe(1);
    expect(report.unparsedDomains).toEqual([]);
    expect(report.generatedAt).toBe('2026-12-12T00:00:00.000Z');
    const [d] = report.domains;
    expect(d?.domainFeatures).toEqual(['case-insensitive']);
    expect(d?.links).toBe(6);
    expect(d?.unparsed).toBe(1);
    expect(d?.findings.map((f) => f.idString)).toEqual([
      'lnk_plus',
      'lnk_geo',
      'lnk_region',
      'lnk_noslug',
      'lnk_pw',
    ]);
    expect(d?.findings[0]).toMatchObject({
      slug: 'abc+',
      slugFindings: ['plus', 'invalid-slug', 'misrouted'],
      routesAs: 'preview of "abc"',
      features: [],
    });
    expect(d?.findings[1]).toMatchObject({
      slugFindings: [],
      routesAs: null,
      features: ['geo-country'],
    });
    expect(d?.findings[2]?.features).toEqual(['geo-region']);
    expect(d?.findings[3]).toMatchObject({
      slug: null,
      slugFindings: ['invalid-slug'],
      routesAs: null,
    });
    expect(d?.findings[4]?.features).toEqual(['password']);
    expect(report.totals).toEqual({
      domains: 1,
      links: 6,
      linksWithFindings: 5,
    });
  });

  it('reports trailing-slash twins and tolerates missing targeting', () => {
    const plain = parseShortioDomain(shortioDomain());
    if (plain === null) throw new Error('bad fixture');
    const report = buildInventory(
      [
        {
          domain: plain,
          links: [
            link({ idString: 'a1', path: 'a' }),
            link({ idString: 'a2', path: 'a/' }),
          ],
          unparsed: 0,
          targeting: new Map(),
        },
      ],
      new Date(0),
    );
    expect(report.domains[0]?.trailingSlashTwins).toEqual([['a', 'a/']]);
    expect(report.totals.linksWithFindings).toBe(1);
  });
});
