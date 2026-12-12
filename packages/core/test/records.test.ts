import { describe, expect, it } from 'vitest';
import { parseLinkRecord } from '../src/types';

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
      utm: { source: 'linkedin', medium: 'social', term: 't' },
      startsAt: '2026-01-01T00:00:00Z',
      expiresAt: '2026-12-31T23:59:59.000+01:00',
      expiredDestination: 'http://example.com/gone',
      og: { title: 'T', description: 'D', image: 'https://x.test/i.png', siteName: 'S' },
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
    ['__proto__ utm key', { utm: JSON.parse('{"__proto__":"x"}') }],
    ['__proto__ og key', { og: JSON.parse('{"__proto__":"x"}') }],
    ['numeric expiredDestination', { expiredDestination: 5 }],
    ['ftp expiredDestination', { expiredDestination: 'ftp://x.test/' }],
    ['null expiredDestination', { expiredDestination: null }],
    ['string utm', { utm: 'x' }],
    ['null utm', { utm: null }],
    ['array utm', { utm: [] }],
    ['unknown utm key', { utm: { id: 'x' } }],
    ['numeric utm value', { utm: { source: 1 } }],
    ['string og', { og: 'x' }],
    ['array og', { og: [] }],
    ['numeric og title', { og: { title: 1 } }],
    ['numeric og image', { og: { image: 1 } }],
  ])('returns null for %s', (_name, patch) => {
    expect(parseLinkRecord({ ...valid(), ...patch })).toBeNull();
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
