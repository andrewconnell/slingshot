import { describe, expect, it } from 'vitest';
import {
  kvDomainKey,
  kvLinkKey,
  LINK_KV_TTL_SECONDS,
  normalizeHostname,
} from '../src/kv';

describe('normalizeHostname', () => {
  it.each([
    ['ACONN.me.', 'aconn.me'],
    ['aconn.me', 'aconn.me'],
    ['Aka.CodeDeployGo.Live', 'aka.codedeploygo.live'],
  ])('normalizes %s to %s', (input, expected) => {
    expect(normalizeHostname(input)).toBe(expected);
  });
});

describe('kvLinkKey', () => {
  it('normalizes the hostname and keeps the slug', () => {
    expect(kvLinkKey('ACONN.me.', '7YpFM7')).toBe('link:aconn.me:7YpFM7');
  });

  it('is case-sensitive for slugs', () => {
    expect(kvLinkKey('aconn.me', '7YpFM7')).not.toBe(
      kvLinkKey('aconn.me', '7ypfm7'),
    );
  });
});

describe('kvDomainKey', () => {
  it('normalizes the hostname', () => {
    expect(kvDomainKey('aconn.me.')).toBe('domain:aconn.me');
  });
});

describe('LINK_KV_TTL_SECONDS', () => {
  it('is 14 days', () => {
    expect(LINK_KV_TTL_SECONDS).toBe(1209600);
  });
});
