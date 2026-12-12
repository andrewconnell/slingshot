import { describe, expect, it } from 'vitest';
import { isHttpUrl, isIsoDateTime } from '../src/index';
import {
  addIsoDuration,
  expandSlugPattern,
  isValidSlugPattern,
  parseIsoDuration,
  SLUG_VARIABLE,
  slugPatternVariables,
} from '../src/template';

describe('SLUG_VARIABLE', () => {
  it('is not global, so test() keeps no lastIndex state', () => {
    expect(SLUG_VARIABLE.global).toBe(false);
    expect(SLUG_VARIABLE.test('{a}')).toBe(true);
    expect(SLUG_VARIABLE.test('{a}')).toBe(true);
  });
});

describe('slugPatternVariables', () => {
  it.each([
    ['{stem}-li', ['stem']],
    ['{a}-{b}-{a}', ['a', 'b']],
    ['fixed', []],
  ])('lists the variables of %s', (pattern, names) => {
    expect(slugPatternVariables(pattern)).toEqual(names);
  });
});

describe('isValidSlugPattern', () => {
  it.each(['{stem}-li', '{stem}', 'x{n}y', 'fixed'])('accepts %s', (p) => {
    expect(isValidSlugPattern(p)).toBe(true);
  });

  it.each([
    '',
    '.{stem}',
    '{Stem}',
    '{stem',
    'stem}',
    '{1x}',
    'a b',
    '{stem}+qr',
    'a'.repeat(129),
  ])('rejects %j', (p) => {
    expect(isValidSlugPattern(p)).toBe(false);
  });
});

describe('expandSlugPattern', () => {
  it('substitutes the variables and ignores extras', () => {
    expect(
      expandSlugPattern('{stem}-li', { stem: 'my-post', extra: 'x' }),
    ).toEqual({ ok: true, slug: 'my-post-li' });
  });

  it('lists every missing variable', () => {
    expect(expandSlugPattern('{stem}-{n}', {})).toEqual({
      ok: false,
      missing: ['stem', 'n'],
    });
  });

  it('does not validate the result', () => {
    expect(expandSlugPattern('{stem}', { stem: 'a b' })).toEqual({
      ok: true,
      slug: 'a b',
    });
  });

  it('substitutes a repeated variable everywhere', () => {
    expect(expandSlugPattern('{a}-{a}', { a: 'x' })).toEqual({
      ok: true,
      slug: 'x-x',
    });
  });
});

describe('parseIsoDuration', () => {
  const zero = { years: 0, months: 0, weeks: 0, days: 0, hours: 0, minutes: 0 };

  it.each([
    ['P30D', { days: 30 }],
    ['P2W', { weeks: 2 }],
    ['P1Y2M', { years: 1, months: 2 }],
    ['PT12H', { hours: 12 }],
    ['P1DT2H30M', { days: 1, hours: 2, minutes: 30 }],
  ])('parses %s', (text, parts) => {
    expect(parseIsoDuration(text)).toEqual({ ...zero, ...parts });
  });

  it.each([
    'P',
    'PT',
    'P1DT',
    'P1S',
    'PT1S',
    '1D',
    'P1.5D',
    '-P1D',
    'p1d',
    '',
    'P10000D',
  ])('rejects %j', (text) => {
    expect(parseIsoDuration(text)).toBeNull();
  });
});

describe('addIsoDuration', () => {
  const add = (start: string, text: string): string =>
    addIsoDuration(new Date(start), parseIsoDuration(text)!).toISOString();

  it.each([
    ['2026-01-31T10:00:00.000Z', 'P1M', '2026-02-28T10:00:00.000Z'],
    ['2024-01-31T00:00:00.000Z', 'P1M', '2024-02-29T00:00:00.000Z'],
    ['2024-02-29T00:00:00.000Z', 'P1Y', '2025-02-28T00:00:00.000Z'],
    ['2026-12-12T00:00:00.000Z', 'P30D', '2027-01-11T00:00:00.000Z'],
    ['2026-12-12T00:00:00.000Z', 'P2W', '2026-12-26T00:00:00.000Z'],
    ['2026-12-12T23:00:00.000Z', 'PT2H30M', '2026-12-13T01:30:00.000Z'],
    // years 0-99 stay themselves: year 0 is a leap year, 1900 is not
    ['0000-01-31T00:00:00.000Z', 'P1M', '0000-02-29T00:00:00.000Z'],
    ['0096-01-31T00:00:00.000Z', 'P1M', '0096-02-29T00:00:00.000Z'],
  ])('%s + %s = %s', (start, text, expected) => {
    expect(add(start, text)).toBe(expected);
  });

  it('does not change the start date', () => {
    const start = new Date('2026-01-31T10:00:00.000Z');
    addIsoDuration(start, parseIsoDuration('P1M')!);
    expect(start.toISOString()).toBe('2026-01-31T10:00:00.000Z');
  });
});

describe('isHttpUrl', () => {
  it('accepts http and https URLs', () => {
    expect(isHttpUrl('https://x.test/')).toBe(true);
  });

  it.each(['ftp://x.test/', 'https://x.test/é', 'https://x.test/a b', 5])(
    'rejects %j',
    (x) => {
      expect(isHttpUrl(x)).toBe(false);
    },
  );

  it('accepts the href form of a non-ASCII URL', () => {
    expect(isHttpUrl(new URL('https://x.test/é').href)).toBe(true);
  });
});

describe('isIsoDateTime', () => {
  it.each(['2026-02-28T00:00:00+01:00', '2026-02-28T00:00:00.000Z'])(
    'accepts %s',
    (x) => {
      expect(isIsoDateTime(x)).toBe(true);
    },
  );

  it.each([
    '2026-02-30T00:00:00Z',
    '2026-02-28T00:00:00',
    '+010000-01-01T00:00:00.000Z',
  ])('rejects %s', (x) => {
    expect(isIsoDateTime(x)).toBe(false);
  });
});
