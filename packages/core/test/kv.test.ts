import { describe, expect, it } from 'vitest';
import { kvDomainKey, kvLinkKey } from '../src/kv';

describe('kvLinkKey', () => {
  it('lowercases the hostname and keeps the slug', () => {
    expect(kvLinkKey('ACONN.me', '7YpFM7')).toBe('link:aconn.me:7YpFM7');
  });

  it('is case-sensitive for slugs', () => {
    expect(kvLinkKey('aconn.me', '7YpFM7')).not.toBe(
      kvLinkKey('aconn.me', '7ypfm7'),
    );
  });
});

describe('kvDomainKey', () => {
  it('lowercases the hostname', () => {
    expect(kvDomainKey('ACONN.me')).toBe('domain:aconn.me');
  });
});
