import { describe, expect, it } from 'vitest';
import { parseDomainRecord, parseLinkRecord } from '../src/types';

const valid = () => ({
  v: 1,
  id: 'lnk_1',
  destination: 'https://example.com/page?a=1',
  status: 302,
  ogPassthrough: false,
});

describe('parseLinkRecord', () => {
  it('round-trips a minimal record as a fresh object', () => {
    const input = valid();
    const out = parseLinkRecord(input);
    expect(out).toEqual(input);
    expect(out).not.toBe(input);
  });

  it('round-trips a full record', () => {
    const input = {
      ...valid(),
      status: 301,
      ogPassthrough: true,
      title: 'T',
      createdAt: '2026-01-01T00:00:00.000Z',
      utm: { source: 'linkedin', medium: 'social', term: 't' },
      startsAt: '2026-01-01T00:00:00Z',
      expiresAt: '2026-12-31T23:59:59.000+01:00',
      expiredDestination: 'http://example.com/gone',
      og: {
        title: 'T',
        description: 'D',
        image: 'https://x.test/i.png',
        siteName: 'S',
      },
    };
    const out = parseLinkRecord(input);
    expect(out).toEqual(input);
    expect(out?.utm).not.toBe(input.utm);
    expect(out?.og).not.toBe(input.og);
  });

  it('drops unknown top-level keys', () => {
    expect(parseLinkRecord({ ...valid(), extra: 1 })).toEqual(valid());
  });

  it.each([301, 302, 307, 308])('accepts status %i', (status) => {
    expect(parseLinkRecord({ ...valid(), status })?.status).toBe(status);
  });

  it.each([
    ['v 2', { v: 2 }],
    ['missing v', { v: undefined }],
    ['missing id', { id: undefined }],
    ['numeric id', { id: 5 }],
    ['missing destination', { destination: undefined }],
    ['ftp destination', { destination: 'ftp://example.com/' }],
    ['newline in destination', { destination: 'https://example.com/a\nb' }],
    ['tab in destination', { destination: 'https://example.com/a\tb' }],
    ['space in destination', { destination: 'https://example.com/a b' }],
    ['sharp s in destination', { destination: 'https://example.com/ß' }],
    ['CJK in destination', { destination: 'https://example.com/日本' }],
    ['javascript destination', { destination: 'javascript:alert(1)' }],
    ['relative destination', { destination: '/x' }],
    ['non-string destination', { destination: 5 }],
    ['status 200', { status: 200 }],
    ['status string', { status: '302' }],
    ['missing ogPassthrough', { ogPassthrough: undefined }],
    ['string ogPassthrough', { ogPassthrough: 'true' }],
    ['numeric startsAt', { startsAt: 5 }],
    ['non-date startsAt', { startsAt: 'tomorrow' }],
    ['date-only startsAt', { startsAt: '2026-01-01' }],
    ['numeric expiresAt', { expiresAt: 5 }],
    ['non-date expiresAt', { expiresAt: 'nope' }],
    ['impossible expiresAt', { expiresAt: '2026-13-45T00:00:00Z' }],
    ['rollover startsAt', { startsAt: '2026-02-30T00:00:00Z' }],
    ['rollover expiresAt', { expiresAt: '2026-04-31T10:00:00+01:00' }],
    ['non-leap Feb 29', { expiresAt: '2027-02-29T00:00:00Z' }],
    ['T24:00 startsAt', { startsAt: '2026-01-01T24:00:00Z' }],
    ['T24:00 without seconds', { expiresAt: '2026-01-01T24:00Z' }],
    ['minute 60', { expiresAt: '2026-01-01T10:60:00Z' }],
    ['second 60', { expiresAt: '2026-01-01T10:00:60Z' }],
    ['numeric title', { title: 5 }],
    ['non-date createdAt', { createdAt: 'yesterday' }],
    ['rollover createdAt', { createdAt: '2026-02-30T00:00:00Z' }],
    ['numeric expiredDestination', { expiredDestination: 5 }],
    ['ftp expiredDestination', { expiredDestination: 'ftp://x.test/' }],
    ['null expiredDestination', { expiredDestination: null }],
    ['string utm', { utm: 'x' }],
    ['null utm', { utm: null }],
    ['array utm', { utm: [] }],
    ['numeric utm value', { utm: { source: 1 } }],
    ['string og', { og: 'x' }],
    ['array og', { og: [] }],
    ['numeric og title', { og: { title: 1 } }],
    ['numeric og image', { og: { image: 1 } }],
  ])('returns null for %s', (_name, patch) => {
    expect(parseLinkRecord({ ...valid(), ...patch })).toBeNull();
  });

  it('drops unknown nested keys', () => {
    expect(
      parseLinkRecord({ ...valid(), utm: { source: 'a', id: 'x' } })?.utm,
    ).toEqual({ source: 'a' });
    const noUtm = parseLinkRecord({ ...valid(), utm: { id: 'x' } });
    expect(noUtm).not.toBeNull();
    expect(Object.hasOwn(noUtm as object, 'utm')).toBe(false);
    const noOg = parseLinkRecord({ ...valid(), og: { nope: 'x' } });
    expect(Object.hasOwn(noOg as object, 'og')).toBe(false);
    const out = parseLinkRecord({
      ...valid(),
      og: JSON.parse('{"__proto__":"x","title":"T"}'),
    });
    expect(out?.og).toEqual({ title: 'T' });
    expect(Object.getPrototypeOf(out?.og)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).title).toBeUndefined();
  });

  it('treats year 0000 as a leap year', () => {
    // Date.parse accepts it, and 0000 is leap in the proleptic calendar
    expect(
      parseLinkRecord({ ...valid(), expiresAt: '0000-02-29T00:00:00Z' })
        ?.expiresAt,
    ).toBe('0000-02-29T00:00:00Z');
    expect(
      parseLinkRecord({ ...valid(), expiresAt: '0000-02-30T00:00:00Z' }),
    ).toBeNull();
  });

  it.each(['2028-02-29T00:00:00Z', '2026-12-31T23:59:59.999-08:00'])(
    'accepts the real date %s',
    (expiresAt) => {
      expect(parseLinkRecord({ ...valid(), expiresAt })?.expiresAt).toBe(
        expiresAt,
      );
    },
  );

  it.each([null, undefined, 'x', 5, true, [], [valid()]])(
    'returns null for non-object %j',
    (input) => {
      expect(parseLinkRecord(input)).toBeNull();
    },
  );
});

describe('parseDomainRecord', () => {
  const domain = () => ({
    v: 1,
    id: 'dom_1',
    fallback: { kind: 'not-found' },
  });

  it('round-trips a minimal record as a fresh object', () => {
    const input = domain();
    const out = parseDomainRecord(input);
    expect(out).toEqual(input);
    expect(out).not.toBe(input);
    expect(out?.fallback).not.toBe(input.fallback);
  });

  it('round-trips a record with a root destination and redirect fallback', () => {
    const input = {
      v: 1,
      id: 'dom_1',
      rootDestination: 'https://example.com/',
      fallback: { kind: 'redirect', url: 'https://example.com/404' },
    };
    expect(parseDomainRecord(input)).toEqual(input);
  });

  it('drops unknown keys', () => {
    expect(parseDomainRecord({ ...domain(), extra: 1 })).toEqual(domain());
    expect(
      parseDomainRecord({
        ...domain(),
        fallback: { kind: 'not-found', url: 'x' },
      }),
    ).toEqual(domain());
  });

  it.each([
    ['v 2', { v: 2 }],
    ['missing id', { id: undefined }],
    ['ftp rootDestination', { rootDestination: 'ftp://x.test/' }],
    ['missing fallback', { fallback: undefined }],
    ['other fallback kind', { fallback: { kind: 'other' } }],
    ['redirect without url', { fallback: { kind: 'redirect' } }],
    [
      'javascript fallback url',
      { fallback: { kind: 'redirect', url: 'javascript:alert(1)' } },
    ],
  ])('returns null for %s', (_name, patch) => {
    expect(parseDomainRecord({ ...domain(), ...patch })).toBeNull();
  });

  it.each([null, 'x', []])('returns null for non-object %j', (input) => {
    expect(parseDomainRecord(input)).toBeNull();
  });
});
