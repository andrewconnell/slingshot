import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ConfigError,
  adminOrigin,
  githubIdentityKey,
  isAllowed,
  microsoftIdentityKey,
  parseAllowList,
} from '../src/config';

const TID = '9188040D-6C67-4C5B-B112-36A304B66DAD';
const OID = '00000000-0000-0000-1111-222233334444';
const MS_KEY = `microsoft:${TID.toLowerCase()}/${OID}`;
const LIST = `github:1001, microsoft:${TID}/${OID}\nmicrosoft:11111111-2222-3333-4444-555555555555/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee`;

afterEach(() => {
  vi.restoreAllMocks();
});

describe('adminOrigin', () => {
  it('returns the https origin for a valid hostname', () => {
    expect(adminOrigin({ CLOUDFLARE_WORKER_ADMIN_HOSTNAME: 'links.andrewconnell.com' })).toBe(
      'https://links.andrewconnell.com',
    );
  });

  it.each(['', 'Links.Example.com', 'example', 'https://x.test', 'x.test/path'])(
    'rejects %j without echoing the value',
    (value) => {
      const call = () => adminOrigin({ CLOUDFLARE_WORKER_ADMIN_HOSTNAME: value });
      expect(call).toThrow(ConfigError);
      expect(call).toThrow(/CLOUDFLARE_WORKER_ADMIN_HOSTNAME/);
      if (value !== '') expect(call).not.toThrow(value);
    },
  );
});

describe('identity keys', () => {
  it('builds a github key', () => {
    expect(githubIdentityKey(1001)).toBe('github:1001');
  });

  it('lowercases both microsoft ids', () => {
    expect(microsoftIdentityKey(TID, OID.toUpperCase())).toBe(MS_KEY);
  });
});

describe('parseAllowList', () => {
  it('parses mixed separators and lowercases', () => {
    const set = parseAllowList(LIST);
    expect(set.size).toBe(3);
    expect(set.has(MS_KEY)).toBe(true);
    expect(set.has('github:1001')).toBe(true);
  });

  it.each(['', ' , '])('yields an empty set for %j', (raw) => {
    expect(parseAllowList(raw).size).toBe(0);
  });

  it.each([
    'github:octocat',
    'github:0',
    'gitlab:1',
    'microsoft:not-a-guid/x',
    `microsoft:${TID}`,
  ])('rejects %s', (raw) => {
    expect(() => parseAllowList(raw)).toThrow(ConfigError);
  });

  it('names the one-based entry and the setting, not the value', () => {
    const call = () => parseAllowList('github:1, bad');
    expect(call).toThrow(/entry 2/);
    expect(call).toThrow(/CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES/);
    expect(call).not.toThrow(/bad/);
  });
});

describe('isAllowed', () => {
  const env = { CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES: LIST };

  it('allows a listed github identity', () => {
    expect(isAllowed(env, 'github:1001')).toBe('allowed');
  });

  it('allows a listed identity regardless of case', () => {
    expect(isAllowed(env, `MICROSOFT:${TID}/${OID}`)).toBe('allowed');
  });

  it('denies an unlisted identity', () => {
    expect(isAllowed(env, 'github:2002')).toBe('denied');
  });

  it('denies everyone on an empty list', () => {
    expect(isAllowed({ CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES: '' }, 'github:1001')).toBe(
      'denied',
    );
  });

  it('reports misconfigured with a fixed log line', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(isAllowed({ CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES: 'github:x' }, 'github:1001')).toBe(
      'misconfigured',
    );
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]).toEqual(['allow-list invalid']);
  });

  it('reports misconfigured when the setting is unset', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const unset = { CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES: undefined as unknown as string };
    expect(isAllowed(unset, 'github:1001')).toBe('misconfigured');
    expect(spy.mock.calls).toEqual([['allow-list invalid']]);
  });
});
