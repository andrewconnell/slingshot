import { describe, expect, it, vi } from 'vitest';
import { UpstreamError } from '../src/upstream/errors';
import { githubAuthorizeUrl, githubIdentity } from '../src/upstream/github';
import {
  MICROSOFT_AUTHORITY,
  microsoftAuthorizeUrl,
  microsoftIdentity,
} from '../src/upstream/microsoft';
import { pkcePair, randomToken } from '../src/upstream/pkce';
import { base64url } from '../src/encoding';
import { captureLogs, mockFetch } from './helpers/fetch-mock';
import {
  microsoftKeys,
  msClaims,
  MSA_OID,
  MSA_TENANT,
  WORK_OID,
  WORK_TENANT,
} from './helpers/microsoft';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

describe('pkce', () => {
  it('builds an S256 verifier and challenge', async () => {
    const { verifier, challenge } = await pkcePair();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const digest = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(verifier),
    );
    expect(challenge).toBe(base64url(new Uint8Array(digest)));
  });

  it('makes distinct random tokens', () => {
    const a = randomToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(randomToken()).not.toBe(a);
  });
});

describe('mockFetch', () => {
  it('throws for an unmatched request', async () => {
    mockFetch({});
    await expect(fetch('https://unmocked.test/')).rejects.toThrow(
      'unmocked fetch: GET https://unmocked.test/',
    );
  });

  it('records unmatched requests', async () => {
    const { unmatched } = mockFetch({});
    await fetch('https://unmocked.test/x?q=1').catch(() => undefined);
    expect(unmatched).toEqual(['GET https://unmocked.test/x']);
  });

  it('captureLogs joins strings and objects', () => {
    const logs = captureLogs();
    console.log('a', { b: 1 });
    console.error('c');
    expect(logs.text()).toBe('a {"b":1}\nc');
  });

  it('captureLogs shows errors and their causes', () => {
    const logs = captureLogs();
    console.error(new Error('x-secret'));
    console.error('m', new Error('a', { cause: new Error('x-cause') }));
    expect(logs.text()).toContain('x-secret');
    expect(logs.text()).toContain('x-cause');
  });

  it('captureLogs survives unserialisable values', () => {
    const logs = captureLogs();
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    console.log(circular, undefined, 1n);
    expect(logs.text()).toBe('[object Object] undefined 1');
  });
});

describe('github', () => {
  const base = {
    code: 'the-code',
    verifier: 'the-verifier',
    redirectUri: 'https://admin.test/callback/github',
    clientId: 'cid',
    clientSecret: 'csecret',
  };
  const token = () => json({ access_token: 'gho_x' });
  const user =
    (body: unknown, status = 200) =>
    () =>
      json(body, status);

  it('builds the authorize URL', () => {
    const url = new URL(
      githubAuthorizeUrl({
        clientId: 'cid',
        redirectUri: 'https://admin.test/callback/github',
        state: 's',
        challenge: 'c',
      }),
    );
    expect(`${url.origin}${url.pathname}`).toBe(
      'https://github.com/login/oauth/authorize',
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'cid',
      redirect_uri: 'https://admin.test/callback/github',
      state: 's',
      code_challenge: 'c',
      code_challenge_method: 'S256',
      allow_signup: 'false',
    });
  });

  it('returns the numeric account id', async () => {
    const { calls } = mockFetch({
      'POST https://github.com/login/oauth/access_token': token,
      'GET https://api.github.com/user': user({ id: 1001, login: 'octo' }),
    });
    await expect(githubIdentity(base)).resolves.toEqual({
      provider: 'github',
      subject: '1001',
      key: 'github:1001',
    });
    const form = new URLSearchParams(await calls[0].text());
    expect(form.get('code_verifier')).toBe('the-verifier');
    expect(form.get('code')).toBe('the-code');
    expect(calls[0].headers.get('accept')).toBe('application/json');
    expect(calls[1].headers.get('user-agent')).toBe('slingshot-admin');
    expect(calls[1].headers.get('authorization')).toBe('Bearer gho_x');
  });

  const userUrl = 'GET https://api.github.com/user';
  const tokenUrl = 'POST https://github.com/login/oauth/access_token';
  it.each([
    [
      'bad code',
      { [tokenUrl]: () => json({ error: 'bad_verification_code' }) },
    ],
    ['non-object token body', { [tokenUrl]: () => json('nope') }],
    ['token 500', { [tokenUrl]: () => json({}, 500) }],
    ['token not json', { [tokenUrl]: () => new Response('<html>') }],
    ['user 401', { [tokenUrl]: token, [userUrl]: user({}, 401) }],
    ['string id', { [tokenUrl]: token, [userUrl]: user({ id: '1001' }) }],
    ['zero id', { [tokenUrl]: token, [userUrl]: user({ id: 0 }) }],
    ['fractional id', { [tokenUrl]: token, [userUrl]: user({ id: 1.5 }) }],
    ['unsafe id', { [tokenUrl]: token, [userUrl]: user({ id: 2 ** 60 }) }],
    ['non-object user', { [tokenUrl]: token, [userUrl]: user(null) }],
    ['array user', { [tokenUrl]: token, [userUrl]: user([1]) }],
    [
      'network failure',
      {
        [tokenUrl]: () => {
          throw new TypeError('boom');
        },
      },
    ],
    [
      'timeout',
      {
        [tokenUrl]: () => {
          throw new DOMException('timed out', 'TimeoutError');
        },
      },
    ],
  ])('rejects: %s', async (_name, routes) => {
    const { unmatched } = mockFetch(routes);
    const logs = captureLogs();
    const error = await githubIdentity(base).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UpstreamError);
    expect(unmatched).toEqual([]);
    const message = (error as Error).message;
    for (const secret of ['the-code', 'the-verifier', 'csecret', 'gho_x']) {
      expect(message).not.toContain(secret);
      expect(logs.text()).not.toContain(secret);
    }
  });
});

describe('microsoft', () => {
  const clientId = '22222222-3333-4444-5555-666666666666';
  const nonce = 'the-nonce';
  const redirectUri = 'https://admin.test/callback/microsoft';
  const base = {
    code: 'the-code',
    verifier: 'the-verifier',
    nonce,
    redirectUri,
    clientId,
    clientSecret: 'msecret',
  };
  const tokenUrl = `POST ${MICROSOFT_AUTHORITY}/oauth2/v2.0/token`;
  const keysUrl = `GET ${MICROSOFT_AUTHORITY}/discovery/v2.0/keys`;

  it('builds the authorize URL', () => {
    const url = new URL(
      microsoftAuthorizeUrl({
        clientId,
        redirectUri,
        state: 's',
        challenge: 'c',
        nonce: 'n',
      }),
    );
    expect(`${url.origin}${url.pathname}`).toBe(
      `${MICROSOFT_AUTHORITY}/oauth2/v2.0/authorize`,
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: clientId,
      response_type: 'code',
      redirect_uri: redirectUri,
      response_mode: 'query',
      scope: 'openid profile',
      state: 's',
      nonce: 'n',
      code_challenge: 'c',
      code_challenge_method: 'S256',
      prompt: 'select_account',
    });
  });

  async function setup(
    claims: Record<string, unknown>,
    opts?: { kid?: string; expiresIn?: string; otherKey?: boolean },
  ) {
    const keys = await microsoftKeys();
    const signer = opts?.otherKey ? await microsoftKeys() : keys;
    const idToken = await signer.sign(claims, opts);
    const mock = mockFetch({
      [tokenUrl]: () => json({ id_token: idToken }),
      [keysUrl]: () => json(keys.jwks),
    });
    return mock;
  }

  it('gives each fetch a 10 s timeout', async () => {
    await setup(good());
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    await microsoftIdentity(base);
    expect(timeout).toHaveBeenCalledTimes(2);
    expect(timeout.mock.calls).toEqual([[10_000], [10_000]]);
  });

  it('accepts a personal-account token', async () => {
    const { calls } = await setup(
      msClaims(MSA_TENANT, MSA_OID, nonce, clientId),
    );
    await expect(microsoftIdentity(base)).resolves.toEqual({
      provider: 'microsoft',
      subject: `${MSA_TENANT}/${MSA_OID}`,
      key: `microsoft:${MSA_TENANT}/${MSA_OID}`,
    });
    const form = new URLSearchParams(await calls[0].text());
    expect(Object.fromEntries(form)).toEqual({
      client_id: clientId,
      client_secret: 'msecret',
      grant_type: 'authorization_code',
      code: 'the-code',
      redirect_uri: redirectUri,
      code_verifier: 'the-verifier',
      scope: 'openid profile',
    });
  });

  it('accepts a work-tenant token and lowercases the key', async () => {
    await setup(
      msClaims(
        WORK_TENANT.toUpperCase(),
        WORK_OID.toUpperCase(),
        nonce,
        clientId,
      ),
    );
    await expect(microsoftIdentity(base)).resolves.toMatchObject({
      key: `microsoft:${WORK_TENANT}/${WORK_OID}`,
    });
  });

  it('honours the injected clock', async () => {
    await setup(msClaims(WORK_TENANT, WORK_OID, nonce, clientId));
    await expect(
      microsoftIdentity({ ...base, now: new Date(Date.now() + 3_600_000) }),
    ).rejects.toBeInstanceOf(UpstreamError);
  });

  const good = () => msClaims(WORK_TENANT, WORK_OID, nonce, clientId);
  const { oid: _oid, ...noOid } = good();
  it.each([
    ['issuer of another tenant', { ...good(), tid: MSA_TENANT }, undefined],
    [
      'common issuer',
      { ...good(), iss: 'https://login.microsoftonline.com/common/v2.0' },
      undefined,
    ],
    ['other audience', { ...good(), aud: 'other-client' }, undefined],
    ['expired', good(), { expiresIn: '-10m' }],
    ['no exp', good(), { expiresIn: '' }],
    ['unknown signing key', good(), { otherKey: true, kid: 'other-key' }],
    ['wrong signature', good(), { otherKey: true }],
    ['nonce mismatch', { ...good(), nonce: 'other' }, undefined],
    ['missing oid', noOid, undefined],
    ['non-string oid', { ...good(), oid: 5 }, undefined],
    ['malformed oid', { ...good(), oid: 'not-a-guid' }, undefined],
    [
      'malformed tid',
      {
        ...good(),
        tid: 'not-a-guid',
        iss: 'https://login.microsoftonline.com/not-a-guid/v2.0',
      },
      undefined,
    ],
  ])('rejects: %s', async (_name, claims, opts) => {
    await setup(claims, opts);
    const logs = captureLogs();
    const error = await microsoftIdentity(base).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(UpstreamError);
    expect((error as Error).message).toMatch(/^microsoft id token: /);
    for (const secret of ['the-code', 'the-verifier', 'msecret', 'eyJ']) {
      expect((error as Error).message).not.toContain(secret);
      expect(logs.text()).not.toContain(secret);
    }
  });

  it.each([
    [
      'token endpoint 400',
      { [tokenUrl]: () => json({ error: 'invalid_grant' }, 400) },
    ],
    ['token without id_token', { [tokenUrl]: () => json({}) }],
    ['token body not an object', { [tokenUrl]: () => json(null) }],
  ])('rejects: %s', async (_name, routes) => {
    const { unmatched } = mockFetch(routes);
    await expect(microsoftIdentity(base)).rejects.toThrow(/^microsoft token: /);
    expect(unmatched).toEqual([]);
  });

  it('rejects: keys endpoint 500 with a valid token', async () => {
    const keys = await microsoftKeys();
    const idToken = await keys.sign(good());
    const { unmatched } = mockFetch({
      [tokenUrl]: () => json({ id_token: idToken }),
      [keysUrl]: () => json(keys.jwks, 500),
    });
    await expect(microsoftIdentity(base)).rejects.toThrow(
      'microsoft keys: unexpected status 500',
    );
    expect(unmatched).toEqual([]);
  });

  it.each([
    ['an object without keys', { nope: true }],
    ['null', null],
  ])('rejects: keys response is %s', async (_name, body) => {
    const keys = await microsoftKeys();
    const idToken = await keys.sign(good());
    mockFetch({
      [tokenUrl]: () => json({ id_token: idToken }),
      [keysUrl]: () => json(body),
    });
    await expect(microsoftIdentity(base)).rejects.toThrow(
      'microsoft keys: not a key set',
    );
  });

  it('rejects: request timeout', async () => {
    mockFetch({
      [tokenUrl]: () => {
        throw new DOMException('timed out', 'TimeoutError');
      },
    });
    await expect(microsoftIdentity(base)).rejects.toThrow(
      'microsoft token: request failed',
    );
  });
});
