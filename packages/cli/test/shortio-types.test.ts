import { describe, expect, it } from 'vitest';
import { isCoveredSlug, parseShortioDomain, parseShortioLink } from '../src/shortio/types.ts';
import { shortioDomain, shortioLink } from './fixtures/shortio.ts';

describe('isCoveredSlug', () => {
  it('covers only the root and catch-all slugs', () => {
    expect(['', '*'].map(isCoveredSlug)).toEqual([true, true]);
    expect([null, 'a', '**', '/'].map(isCoveredSlug)).toEqual([
      false,
      false,
      false,
      false,
    ]);
  });
});

describe('unparsable-date', () => {
  it.each([
    [{ expiresAt: '2027-01-01T00:00:00' }, ['unparsable-date']],
    [{ expiresAt: '2027-01-01T00:00:00z' }, ['unparsable-date']],
    [{ createdAt: 'last week' }, ['unparsable-date']],
    [{ createdAt: Number.NaN }, ['unparsable-date']],
    [{ expiresAt: 5, createdAt: 'x' }, ['unparsable-date']],
    [{ expiresAt: '2027-01-01T00:00:00Z' }, []],
    [{ expiresAt: null }, []],
    [{ expiresAt: undefined, createdAt: null }, []],
    [{ redirectType: 303 }, ['redirect-type-unsupported']],
    [{ redirectType: 'x' }, ['redirect-type-unsupported']],
    [{ redirectType: '301' }, []],
    [{ redirectType: null }, []],
  ])('features from %j are %j', (over, features) => {
    expect(parseShortioLink(shortioLink(over))?.features).toEqual(features);
  });
});

describe('parseShortioLink', () => {
  it('reads a plain link', () => {
    expect(parseShortioLink(shortioLink())).toEqual({
      idString: 'lnk_1',
      slug: '7YpFM7',
      originalURL: 'https://www.example.com/post',
      title: null,
      tags: [],
      utm: {},
      redirectType: null,
      expiresAt: null,
      expiredURL: null,
      createdAt: '2021-03-04T05:06:07.000Z',
      features: [],
    });
  });

  it.each([
    [{ path: 'my-link', displayPath: 'My-Link' }, 'My-Link'],
    [{ path: 'my-link', displayPath: '' }, 'my-link'],
    [{ path: null }, null],
    [{ path: null, displayPath: 3 }, null],
  ])('slug from %j is %j', (over, slug) => {
    expect(parseShortioLink(shortioLink(over))?.slug).toBe(slug);
  });

  it.each([
    [{ redirectType: '308' }, 308],
    [{ redirectType: 301 }, 301],
    [{ redirectType: '307' }, 307],
    [{ redirectType: 'x' }, null],
    [{ redirectType: 303 }, null],
    [{ redirectType: '0301' }, 301],
    [{ redirectType: '301.0' }, null],
    [{ redirectType: ' 301' }, null],
    [{ redirectType: '' }, null],
    [{ redirectType: '0x12d' }, null],
    [{ redirectType: '3e2' }, null],
    [{ redirectType: 301.5 }, null],
    [{ redirectType: true }, null],
  ])('redirectType from %j is %j', (over, type) => {
    expect(parseShortioLink(shortioLink(over))?.redirectType).toBe(type);
  });

  it.each([
    [{ expiresAt: 1798761600000 }, '2027-01-01T00:00:00.000Z'],
    [{ expiresAt: '2027-01-01T00:00:00Z' }, '2027-01-01T00:00:00.000Z'],
    [{ expiresAt: 'soon' }, null],
    [{ expiresAt: 1e20 }, null],
    [{ expiresAt: Number.NaN }, null],
    [{ expiresAt: '2027-01-01' }, '2027-01-01T00:00:00.000Z'],
    [{ expiresAt: '2027-01-01T01:00:00+01:00' }, '2027-01-01T00:00:00.000Z'],
    [{ expiresAt: '2027-01-01T00:00:00.5Z' }, '2027-01-01T00:00:00.500Z'],
    [{ expiresAt: '2027-02-30T00:00:00Z' }, null],
    [{ expiresAt: '2027-01-01T24:00:00Z' }, null],
    [{ expiresAt: '2027-01-01 00:00:00' }, null],
    [{ expiresAt: 'Jan 1 2027' }, null],
    [{ expiresAt: '1798761600000' }, null],
    [{ expiresAt: '' }, null],
    [{ expiresAt: null }, null],
    [{ expiresAt: true }, null],
  ])('expiresAt from %j is %j', (over, iso) => {
    expect(parseShortioLink(shortioLink(over))?.expiresAt).toBe(iso);
  });

  it('reads createdAt the same way', () => {
    expect(
      parseShortioLink(shortioLink({ createdAt: 1798761600000 }))?.createdAt,
    ).toBe('2027-01-01T00:00:00.000Z');
    expect(
      parseShortioLink(shortioLink({ createdAt: undefined }))?.createdAt,
    ).toBeNull();
  });

  it('reads title, tags, utm and expiredURL', () => {
    const link = parseShortioLink(
      shortioLink({
        title: 'A title',
        tags: ['a', 3, 'b'],
        utmSource: 'news',
        utmMedium: '',
        utmCampaign: 'spring',
        utmTerm: 'x',
        utmContent: 'y',
        expiresAt: 1798761600000,
        expiredURL: 'https://x.test/old',
      }),
    );
    expect(link).toMatchObject({
      title: 'A title',
      tags: ['a', 'b'],
      utm: { source: 'news', campaign: 'spring', term: 'x', content: 'y' },
      expiredURL: 'https://x.test/old',
      features: [],
    });
    expect(link?.utm).not.toHaveProperty('medium');
  });

  it('treats a blank title and a non-array tags as empty', () => {
    const link = parseShortioLink(shortioLink({ title: '', tags: 'x' }));
    expect(link).toMatchObject({ title: null, tags: [] });
  });

  it.each([
    [{ hasPassword: true }, ['password']],
    [{ password: 'pw' }, ['password']],
    [{ password: '' }, []],
    [{ iphoneURL: 'https://x.test/' }, ['device-targeting']],
    [{ androidURL: 'https://x.test/' }, ['device-targeting']],
    [{ splitURL: 'https://x.test/' }, ['ab-split']],
    [{ splitURLV2: [{ url: 'https://x.test/', percent: 50 }] }, ['ab-split']],
    [{ splitURLV2: [] }, []],
    [{ languages: { en: 'https://x.test/' } }, ['language-targeting']],
    [{ languages: {} }, []],
    [{ cloaking: true }, ['cloaking']],
    [{ pageType: 2 }, ['special-page']],
    [{ pageType: null }, []],
    [{ clicksLimit: 0 }, ['clicks-limit']],
    [{ clicksLimit: null }, []],
    [{ ttl: 5 }, ['ttl']],
    [{ ttl: null }, []],
    [{ skipQS: true }, ['skip-query-string']],
    [{ integrationGA: 'G-1' }, ['tracking-integration']],
    [{ integrationGA: '' }, []],
    [{ archived: true }, ['archived']],
    [{ originalURL: 'ftp://x.test/' }, ['destination-not-http']],
    [{ originalURL: 'not a url' }, ['destination-not-http']],
    [{ originalURL: ' https://x.test/' }, ['destination-not-http']],
    [{ originalURL: 'https://x.test/\t' }, ['destination-not-http']],
    [{ originalURL: 'https://x.test/\u0001' }, ['destination-not-http']],
    [{ expiredURL: 'https://x.test/old' }, ['expired-url-without-expiry']],
    [
      { expiredURL: 'https://x.test/old', expiresAt: 1798761600000 },
      [],
    ],
  ])('features of %j are %j', (over, features) => {
    expect(parseShortioLink(shortioLink(over))?.features).toEqual(features);
  });

  it('lists several features in a stable order', () => {
    const link = parseShortioLink(
      shortioLink({ archived: true, hasPassword: true, cloaking: true }),
    );
    expect(link?.features).toEqual(['password', 'cloaking', 'archived']);
  });

  it.each([
    ['a missing idString', shortioLink({ idString: undefined })],
    ['an empty idString', shortioLink({ idString: '' })],
    ['a missing originalURL', shortioLink({ originalURL: undefined })],
    ['a string', 'x'],
    ['null', null],
    ['an array', []],
  ])('returns null for %s', (_name, input) => {
    expect(parseShortioLink(input)).toBeNull();
  });
});

describe('parseShortioDomain', () => {
  it('reads a plain domain', () => {
    expect(parseShortioDomain(shortioDomain())).toEqual({
      id: 101,
      hostname: 'aconn.me',
      features: [],
    });
  });

  it.each([
    [{ caseSensitive: false }, ['case-insensitive']],
    [{ cloaking: true }, ['domain-cloaking']],
    [{ integrationGA: 'G-1' }, ['domain-tracking-integration']],
    [{ integrationFB: 'x' }, ['domain-tracking-integration']],
    [{ integrationTT: 'x' }, ['domain-tracking-integration']],
    [{ integrationAdroll: 'x' }, ['domain-tracking-integration']],
    [{ integrationGTM: 'x' }, ['domain-tracking-integration']],
    [{ integrationGA: '' }, []],
    [{ preventScraping: 'all' }, ['prevent-scraping']],
    [
      { cloaking: true, integrationGTM: 'GTM-1', preventScraping: 'all' },
      ['domain-cloaking', 'domain-tracking-integration', 'prevent-scraping'],
    ],
  ])('features of %j are %j', (over, features) => {
    expect(parseShortioDomain(shortioDomain(over))?.features).toEqual(features);
  });

  it('normalizes the hostname', () => {
    expect(parseShortioDomain(shortioDomain({ hostname: 'ACONN.me.' }))).toMatchObject({
      hostname: 'aconn.me',
    });
  });

  it.each([
    ['a zero id', shortioDomain({ id: 0 })],
    ['a fractional id', shortioDomain({ id: 1.5 })],
    ['a string id', shortioDomain({ id: '101' })],
    ['a missing hostname', shortioDomain({ hostname: undefined })],
    ['a bad hostname', shortioDomain({ hostname: 'not a host' })],
    ['null', null],
    ['an array', []],
  ])('returns null for %s', (_name, input) => {
    expect(parseShortioDomain(input)).toBeNull();
  });
});
