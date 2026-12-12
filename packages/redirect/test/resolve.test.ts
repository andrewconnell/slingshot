import type { LinkRecord } from '@andrewconnell/slingshot-core';
import { describe, expect, it } from 'vitest';
import { mergeQuery, resolveLink } from '../src/resolve';

const base: LinkRecord = {
  v: 1,
  id: 'l1',
  destination: 'https://example.com/',
  status: 302,
  ogPassthrough: false,
};
const STARTS = '2026-06-01T00:00:00Z';
const EXPIRES = '2026-07-01T00:00:00Z';

describe('resolveLink', () => {
  it('is active without dates', () => {
    expect(resolveLink(base, Date.now())).toEqual({ kind: 'active' });
  });

  it('is unavailable one millisecond before startsAt', () => {
    const record = { ...base, startsAt: STARTS };
    expect(resolveLink(record, Date.parse(STARTS) - 1)).toEqual({
      kind: 'unavailable',
    });
  });

  it('is active from startsAt, inclusive', () => {
    const record = { ...base, startsAt: STARTS };
    expect(resolveLink(record, Date.parse(STARTS))).toEqual({
      kind: 'active',
    });
  });

  it('is active one millisecond before expiresAt', () => {
    const record = { ...base, expiresAt: EXPIRES };
    expect(resolveLink(record, Date.parse(EXPIRES) - 1)).toEqual({
      kind: 'active',
    });
  });

  it('is expired at expiresAt with an expiredDestination', () => {
    const record = {
      ...base,
      expiresAt: EXPIRES,
      expiredDestination: 'https://example.com/gone',
    };
    expect(resolveLink(record, Date.parse(EXPIRES))).toEqual({
      kind: 'expired',
      url: 'https://example.com/gone',
    });
  });

  it('is unavailable at expiresAt without an expiredDestination', () => {
    const record = { ...base, expiresAt: EXPIRES };
    expect(resolveLink(record, Date.parse(EXPIRES))).toEqual({
      kind: 'unavailable',
    });
  });
});

describe('resolveLink with an offset', () => {
  it('reads +02:00 as local time', () => {
    const record = { ...base, startsAt: '2026-06-01T02:00:00+02:00' };
    const utc = Date.parse('2026-06-01T00:00:00Z');
    expect(resolveLink(record, utc - 1)).toEqual({ kind: 'unavailable' });
    expect(resolveLink(record, utc)).toEqual({ kind: 'active' });
  });
});

describe('mergeQuery', () => {
  it.each([
    [
      'https://example.com/a?q=a%20b',
      undefined,
      '',
      'https://example.com/a?q=a%20b',
    ],
    [
      'https://example.com/a?q=a%20b',
      { source: 'linkedin', medium: 'social' },
      '',
      'https://example.com/a?q=a%20b&utm_source=linkedin&utm_medium=social',
    ],
    [
      'https://example.com/a#top',
      { source: 'x' },
      '',
      'https://example.com/a?utm_source=x#top',
    ],
    [
      'https://example.com/',
      { source: 'linkedin' },
      '?ref=nl',
      'https://example.com/?utm_source=linkedin&ref=nl',
    ],
    [
      'https://example.com/',
      { source: 'linkedin' },
      '?utm_source=mail',
      'https://example.com/?utm_source=mail',
    ],
    [
      'https://example.com/?utm_source=orig',
      { source: 'linkedin' },
      '',
      'https://example.com/?utm_source=linkedin',
    ],
    [
      'https://example.com/',
      undefined,
      '?a=1&a=2',
      'https://example.com/?a=1&a=2',
    ],
    [
      'https://example.com/',
      undefined,
      '?q=a%20b',
      'https://example.com/?q=a+b',
    ],
    // a bare origin keeps its text: no added slash
    [
      'https://example.com',
      { source: 'x' },
      '',
      'https://example.com?utm_source=x',
    ],
    // the raw text, encoding and case of the destination survive
    [
      'HTTPS://Example.com/A%2fb?x=%7e&y=1#F%20g',
      { campaign: 'c' },
      '',
      'HTTPS://Example.com/A%2fb?x=%7e&y=1&utm_campaign=c#F%20g',
    ],
    // a colliding key is removed from the destination, the rest is kept raw
    [
      'https://example.com/a?x=%7e&utm_source=orig&y=1#h',
      { source: 'linkedin' },
      '',
      'https://example.com/a?x=%7e&y=1&utm_source=linkedin#h',
    ],
    [
      'https://example.com/a?id=1',
      undefined,
      '?id=2&id=3',
      'https://example.com/a?id=2&id=3',
    ],
    // an empty pair in the destination's query is kept as written
    [
      'https://example.com/a?&x=1',
      { source: 'x' },
      '',
      'https://example.com/a?&x=1&utm_source=x',
    ],
    // an empty query is not doubled
    [
      'https://example.com/a?',
      { source: 'x' },
      '',
      'https://example.com/a?utm_source=x',
    ],
  ] as const)('%s + %j + %j', (destination, utm, search, expected) => {
    expect(mergeQuery(destination, utm, search)).toBe(expected);
  });
});
