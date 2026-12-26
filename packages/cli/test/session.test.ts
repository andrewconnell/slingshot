import { describe, expect, it } from 'vitest';
import { HttpError } from '../src/http.ts';
import {
  deleteSession,
  readSession,
  writeSession,
  type Session,
} from '../src/slingshot/credentials.ts';
import { OAuthRequestError } from '../src/slingshot/oauth.ts';
import { sessionToken, staticToken } from '../src/slingshot/session.ts';
import { testDeps } from './helpers/deps.ts';
import { fakeFetch, jsonReply, type Reply } from './helpers/fetch.ts';

const origin = 'https://links.example.com';
const tokenRoute = `POST ${origin}/oauth/token`;
const ENDED = `Your sign-in to ${origin} has ended. Run "slingshot login --api-url ${origin}" again.`;

/** A session that expires `seconds` after the fixed test clock. */
function session(over: Partial<Session> = {}, seconds = 3600): Session {
  return {
    clientId: 'client-1',
    accessToken: 'access-1',
    refreshToken: 'refresh-1',
    expiresAt: new Date(
      Date.parse('2026-12-12T00:00:00.000Z') + seconds * 1000,
    ).toISOString(),
    ...over,
  };
}

const granted = (n: number) =>
  jsonReply(200, {
    access_token: `access-${n}`,
    refresh_token: `refresh-${n}`,
    expires_in: 3600,
  });
const invalidGrant = () => jsonReply(400, { error: 'invalid_grant' });

function setup(stored: Session | null, reply: Reply | Reply[] = granted(2)) {
  const { fetch, calls } = fakeFetch({ [tokenRoute]: reply });
  const deps = testDeps({ fetch });
  if (stored !== null) writeSession(deps, origin, stored);
  return { deps, calls, source: sessionToken(deps, origin) };
}

describe('staticToken', () => {
  it('gives the token and cannot renew it', async () => {
    const source = staticToken('slt_x');
    expect(source.kind).toBe('token');
    expect(await source.get()).toBe('slt_x');
    expect(await source.renew('slt_x')).toBeNull();
  });
});

describe('sessionToken', () => {
  it('uses a token with more than 60 seconds left', async () => {
    const { calls, source } = setup(session({}, 61));
    expect(source.kind).toBe('session');
    expect(await source.get()).toBe('access-1');
    expect(calls).toHaveLength(0);
  });

  it.each([
    ['60 seconds left', session({}, 60)],
    ['nothing left', session({}, -1)],
    ['an expiry that is not a date', session({ expiresAt: 'soon' })],
  ])('refreshes one with %s', async (_name, stored) => {
    const { deps, calls, source } = setup(stored);
    expect(await source.get()).toBe('access-2');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.body).toContain('refresh_token=refresh-1');
    expect(readSession(deps, origin)).toEqual({
      clientId: 'client-1',
      accessToken: 'access-2',
      refreshToken: 'refresh-2',
      expiresAt: '2026-12-12T01:00:00.000Z',
    });
  });

  it('refreshes once for calls made together', async () => {
    const { calls, source } = setup(session({}, 0));
    expect(await Promise.all([source.get(), source.get()])).toEqual([
      'access-2',
      'access-2',
    ]);
    expect(calls).toHaveLength(1);
  });

  it('refreshes once for requests refused together', async () => {
    const { calls, source } = setup(session());
    expect(
      await Promise.all([source.renew('access-1'), source.renew('access-1')]),
    ).toEqual(['access-2', 'access-2']);
    expect(calls).toHaveLength(1);
  });

  it('tries again after a refresh that failed', async () => {
    const { calls, source } = setup(session({}, 0), [
      jsonReply(400, { error: 'invalid_request' }),
      granted(2),
    ]);
    await expect(source.get()).rejects.toBeInstanceOf(OAuthRequestError);
    expect(await source.get()).toBe('access-2');
    expect(calls).toHaveLength(2);
  });

  it('renews a rejected token', async () => {
    const { deps, calls, source } = setup(session());
    expect(await source.renew('access-1')).toBe('access-2');
    expect(calls).toHaveLength(1);
    expect(readSession(deps, origin)?.accessToken).toBe('access-2');
  });

  it('uses a session another command stored', async () => {
    const { deps, calls, source } = setup(session());
    writeSession(deps, origin, session({ accessToken: 'access-9' }));
    expect(await source.renew('access-1')).toBe('access-9');
    expect(calls).toHaveLength(0);
  });

  it('refreshes a stored session that is itself about to expire', async () => {
    const { deps, calls, source } = setup(session());
    writeSession(
      deps,
      origin,
      session({ accessToken: 'access-9', refreshToken: 'refresh-9' }, 30),
    );
    expect(await source.renew('access-1')).toBe('access-2');
    expect(calls[0]?.body).toContain('refresh_token=refresh-9');
  });

  it('recovers when another command refreshed first', async () => {
    const other = session({ accessToken: 'access-9', refreshToken: 'refresh-9' });
    const made = setup(session({}, 0), () => {
      writeSession(made.deps, origin, other);
      return invalidGrant();
    });
    expect(await made.source.get()).toBe('access-9');
    expect(readSession(made.deps, origin)).toEqual(other);
  });

  it('keeps a login made during the refresh', async () => {
    const login = session({
      clientId: 'client-2',
      accessToken: 'access-9',
      refreshToken: 'refresh-9',
    });
    const made = setup(session({}, 0), () => {
      writeSession(made.deps, origin, login);
      return granted(2);
    });
    expect(await made.source.get()).toBe('access-9');
    expect(readSession(made.deps, origin)).toEqual(login);
  });

  it.each(['invalid_grant', 'invalid_client'])(
    'ends a session the Worker refuses with %s',
    async (error) => {
      const { deps, source } = setup(
        session({}, 0),
        jsonReply(400, { error }),
      );
      await expect(source.get()).rejects.toThrow(new Error(ENDED));
      expect(readSession(deps, origin)).toBeNull();
    },
  );

  it('keeps the session when the Worker cannot be reached', async () => {
    const stored = session({}, 0);
    const { deps, source } = setup(stored, () =>
      Promise.reject(new TypeError('down')),
    );
    await expect(source.get()).rejects.toBeInstanceOf(HttpError);
    expect(readSession(deps, origin)).toEqual(stored);
  });

  it('keeps the session on any other refusal', async () => {
    const stored = session({}, 0);
    const { deps, source } = setup(
      stored,
      jsonReply(400, { error: 'invalid_request' }),
    );
    await expect(source.get()).rejects.toMatchObject({
      code: 'invalid_request',
    });
    expect(readSession(deps, origin)).toEqual(stored);
  });

  it.each(['get', 'renew'] as const)(
    '%s reports a session removed meanwhile',
    async (method) => {
      const { deps, calls, source } = setup(session());
      deleteSession(deps, origin);
      const made = method === 'get' ? source.get() : source.renew('access-1');
      await expect(made).rejects.toThrow(new Error(ENDED));
      expect(calls).toHaveLength(0);
    },
  );

  it.each([
    ['granted', granted(2)],
    ['refused', invalidGrant()],
  ])(
    'does not restore a session removed during a refresh that is %s',
    async (_name, reply) => {
      const made = setup(session({}, 0), () => {
        deleteSession(made.deps, origin);
        return reply;
      });
      await expect(made.source.get()).rejects.toThrow(new Error(ENDED));
      expect(readSession(made.deps, origin)).toBeNull();
    },
  );
});
