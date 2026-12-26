import { describe, expect, it } from 'vitest';
import { whoami } from '../src/commands/whoami.ts';
import { UsageError } from '../src/config.ts';
import { writeSession } from '../src/slingshot/credentials.ts';
import { testDeps } from './helpers/deps.ts';
import { fakeFetch, jsonReply } from './helpers/fetch.ts';

const env = {
  SLINGSHOT_API_URL: 'https://links.example.com',
  SLINGSHOT_API_TOKEN: 'slt_secret_value',
};
const me = 'GET https://links.example.com/api/me';

describe('whoami', () => {
  it('prints the account', async () => {
    const { fetch } = fakeFetch({
      [me]: jsonReply(200, { accountId: 'acc-1', via: 'api_token' }),
    });
    const deps = testDeps({ env, fetch });
    expect(await whoami([], deps)).toBe(0);
    expect(deps.stdout).toEqual([
      'Signed in to https://links.example.com as account acc-1 (via api_token).',
    ]);
  });

  it('takes the url from --api-url', async () => {
    const { fetch } = fakeFetch({
      [me]: jsonReply(200, { accountId: 'acc-1', via: 'oauth' }),
    });
    const deps = testDeps({
      env: { SLINGSHOT_API_TOKEN: 'slt_secret_value' },
      fetch,
    });
    expect(await whoami(['--api-url', 'https://links.example.com'], deps)).toBe(0);
  });

  it('needs a sign-in', async () => {
    const deps = testDeps({ env: { SLINGSHOT_API_URL: env.SLINGSHOT_API_URL } });
    await expect(whoami([], deps)).rejects.toThrow(
      new UsageError(
        'Not signed in to https://links.example.com. Run "slingshot login --api-url https://links.example.com", or set SLINGSHOT_API_TOKEN.',
      ),
    );
  });

  it('refuses an unknown option or a positional as a usage error', async () => {
    const deps = testDeps({ env });
    await expect(whoami(['--token', 'x'], deps)).rejects.toBeInstanceOf(
      UsageError,
    );
    await expect(whoami(['extra'], deps)).rejects.toBeInstanceOf(UsageError);
  });

  it('reports a refused token without printing it', async () => {
    const { fetch } = fakeFetch({
      [me]: jsonReply(401, { error: { code: 'unauthorized', message: 'no' } }),
    });
    const deps = testDeps({ env, fetch });
    expect(await whoami([], deps)).toBe(1);
    expect(deps.stderr).toEqual([
      'The API refused the token (401). Check SLINGSHOT_API_TOKEN.',
    ]);
    const all = [...deps.stdout, ...deps.stderr].join('\n');
    expect(all).not.toContain('slt_secret_value');
  });

  it('reports a refused session', async () => {
    const refused = jsonReply(401, {
      error: { code: 'unauthorized', message: 'no' },
    });
    const { fetch, calls } = fakeFetch({
      [me]: refused,
      'POST https://links.example.com/oauth/token': jsonReply(200, {
        access_token: 'access-2',
        refresh_token: 'refresh-2',
        expires_in: 3600,
      }),
    });
    const deps = testDeps({
      env: { SLINGSHOT_API_URL: env.SLINGSHOT_API_URL },
      fetch,
    });
    writeSession(deps, env.SLINGSHOT_API_URL, {
      clientId: 'client-1',
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      expiresAt: '2026-12-12T01:00:00.000Z',
    });
    expect(await whoami([], deps)).toBe(1);
    expect(calls).toHaveLength(3);
    expect(deps.stderr).toEqual([
      'The API refused the sign-in (401). Run "slingshot login" again.',
    ]);
    expect(deps.stdout).toEqual([]);
  });

  it('lets other API errors reach the dispatcher', async () => {
    const { fetch } = fakeFetch({
      [me]: jsonReply(403, { error: { code: 'forbidden', message: 'nope' } }),
    });
    await expect(whoami([], testDeps({ env, fetch }))).rejects.toMatchObject({
      status: 403,
      message: 'nope',
    });
  });
});
