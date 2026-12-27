import { createHash } from 'node:crypto';
import { get } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { login, logout } from '../src/commands/login.ts';
import { UsageError } from '../src/config.ts';
import { main } from '../src/main.ts';
import { OAuthRequestError } from '../src/slingshot/oauth.ts';
import {
  readSession,
  writeSession,
  type Session,
} from '../src/slingshot/credentials.ts';
import { testDeps, type TestDeps } from './helpers/deps.ts';
import {
  fakeFetch,
  jsonReply,
  type RecordedCall,
  type Reply,
} from './helpers/fetch.ts';

const origin = 'https://links.example.com';
const registerRoute = `POST ${origin}/oauth/register`;
const tokenRoute = `POST ${origin}/oauth/token`;
const meRoute = `GET ${origin}/api/me`;
const api = ['--api-url', origin];
const NO_SIGN_IN =
  'No sign-in arrived. If the browser said "Sign-in refused", add the identity it shows to CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES, deploy the admin Worker again, then run this command again.';

const granted = () =>
  jsonReply(200, {
    access_token: 'secret-access-new',
    refresh_token: 'secret-refresh-new',
    expires_in: 3600,
  });
const revoked = () => new Response(null, { status: 200 });

const earlier: Session = {
  clientId: 'client-old',
  accessToken: 'secret-access-old',
  refreshToken: 'secret-refresh-old',
  expiresAt: '2026-12-12T01:00:00.000Z',
};

const made: TestDeps[] = [];
const requests: RecordedCall[][] = [];

// nothing a test printed may hold a token, code or verifier
afterEach(() => {
  const printed = made
    .splice(0)
    .flatMap((deps) => [...deps.stdout, ...deps.stderr])
    .join('\n');
  expect(printed).not.toMatch(/secret-/);
  for (const call of requests.splice(0).flat()) {
    const verifier = new URLSearchParams(call.body ?? '').get('code_verifier');
    if (verifier !== null) expect(printed).not.toContain(verifier);
  }
});

function setup(
  opts: {
    env?: Record<string, string>;
    token?: Reply | Reply[];
    register?: Reply;
  } = {},
) {
  const { fetch, calls } = fakeFetch({
    [registerRoute]:
      opts.register ?? jsonReply(201, { client_id: 'client-new' }),
    [tokenRoute]: opts.token ?? granted(),
    [meRoute]: jsonReply(200, { accountId: 'acc-1', via: 'oauth' }),
  });
  const deps = testDeps({ fetch, env: opts.env ?? {} });
  made.push(deps);
  requests.push(calls);
  return { deps, calls };
}

/** A GET over node:http, as the browser makes it. */
function visit(url: string): Promise<number> {
  return new Promise((resolve, reject) => {
    get(url, { agent: false }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode as number));
    }).on('error', reject);
  });
}

/** Sends the browser back to the CLI from an authorize URL. */
function comeBack(
  authorize: string,
  params: Record<string, string> = { code: 'secret-code' },
): Promise<number> {
  const sent = new URL(authorize).searchParams;
  const query = new URLSearchParams({
    ...params,
    state: sent.get('state') as string,
    iss: origin,
  });
  return visit(`${sent.get('redirect_uri')}?${query.toString()}`);
}

/** A browser that opens and comes back with `params`. */
function browser(deps: TestDeps, params?: Record<string, string>) {
  const opened: string[] = [];
  deps.openBrowser = async (url) => {
    opened.push(url);
    expect(await comeBack(url, params)).toBe(200);
    return true;
  };
  return opened;
}

/** The loopback listener of an authorize URL must be gone. */
async function expectClosed(authorize: string): Promise<void> {
  const redirect = new URL(authorize).searchParams.get('redirect_uri');
  await expect(visit(redirect as string)).rejects.toThrow('ECONNREFUSED');
}

const form = (body: string | null | undefined) =>
  Object.fromEntries(new URLSearchParams(body ?? ''));

describe('login', () => {
  it('signs in', async () => {
    const { deps, calls } = setup();
    const opened = browser(deps);
    expect(await login(api, deps)).toBe(0);
    expect(readSession(deps, origin)).toEqual({
      clientId: 'client-new',
      accessToken: 'secret-access-new',
      refreshToken: 'secret-refresh-new',
      expiresAt: '2026-12-12T01:00:00.000Z',
    });
    expect(deps.stdout).toEqual([
      'Waiting up to 5 minutes for you to sign in in the browser. Press Ctrl-C to stop. If no browser opened, run again with --no-browser.',
      `Signed in to ${origin} as account acc-1 (via oauth).`,
    ]);
    expect(deps.stderr).toEqual([]);

    const sent = new URL(opened[0] as string).searchParams;
    expect(Buffer.from(sent.get('state') as string, 'base64url')).toHaveLength(
      32,
    );
    const exchange = form(calls[1]?.body);
    expect(exchange).toMatchObject({
      grant_type: 'authorization_code',
      client_id: 'client-new',
      code: 'secret-code',
      redirect_uri: sent.get('redirect_uri'),
    });
    expect(sent.get('code_challenge')).toBe(
      createHash('sha256')
        .update(exchange.code_verifier as string)
        .digest('base64url'),
    );
    expect(calls[2]?.headers.get('authorization')).toBe(
      'Bearer secret-access-new',
    );
    await expectClosed(opened[0] as string);
  });

  /** Plays the person who copies the printed URL into a browser. */
  function copyPrintedUrl(deps: TestDeps) {
    const printed: string[] = [];
    const out = deps.out;
    deps.out = (line) => {
      out(line);
      if (line.startsWith(`${origin}/authorize?`)) {
        printed.push(line);
        void comeBack(line);
      }
    };
    return printed;
  }

  it('prints the URL when no browser opens', async () => {
    const { deps } = setup();
    const printed = copyPrintedUrl(deps);
    expect(await login(api, deps)).toBe(0);
    expect(deps.stdout.slice(0, 3)).toEqual([
      'Open this URL to sign in:',
      printed[0],
      'Waiting up to 5 minutes. Press Ctrl-C to stop.',
    ]);
  });

  it('opens no browser with --no-browser', async () => {
    const { deps } = setup();
    const open = vi.fn(() => Promise.resolve(true));
    deps.openBrowser = open;
    const printed = copyPrintedUrl(deps);
    expect(await login([...api, '--no-browser'], deps)).toBe(0);
    expect(open).not.toHaveBeenCalled();
    expect(deps.stdout).toContain('Open this URL to sign in:');
    expect(printed).toHaveLength(1);
  });

  it('takes the origin from SLINGSHOT_API_URL', async () => {
    const { deps } = setup({ env: { SLINGSHOT_API_URL: origin } });
    browser(deps);
    expect(await login([], deps)).toBe(0);
    expect(readSession(deps, origin)).not.toBeNull();
  });

  it('needs an API URL', async () => {
    const { deps, calls } = setup();
    await expect(login([], deps)).rejects.toThrow(UsageError);
    expect(calls).toEqual([]);
  });

  it('replaces an earlier session', async () => {
    let storedAtRevoke: Session | null = null;
    const { deps, calls } = setup({
      token: [
        granted(),
        () => {
          storedAtRevoke = readSession(deps, origin);
          return revoked();
        },
      ],
    });
    writeSession(deps, origin, earlier);
    browser(deps);
    expect(await login(api, deps)).toBe(0);
    expect(form(calls[2]?.body)).toEqual({
      token: 'secret-refresh-old',
      token_type_hint: 'refresh_token',
      client_id: 'client-old',
    });
    // revoked only once the new session was safe on disk
    expect(storedAtRevoke).toMatchObject({ clientId: 'client-new' });
  });

  it('signs in even when the earlier session cannot be ended', async () => {
    const { deps } = setup({
      token: [granted(), jsonReply(400, { error: 'invalid_request' })],
    });
    writeSession(deps, origin, earlier);
    browser(deps);
    expect(await login(api, deps)).toBe(0);
    expect(deps.stderr).toEqual([]);
    expect(readSession(deps, origin)?.clientId).toBe('client-new');
  });

  it('does not wait or retry to end the earlier session', async () => {
    const { deps, calls } = setup({
      token: [granted(), jsonReply(429, {}, { 'retry-after': '60' })],
    });
    writeSession(deps, origin, earlier);
    browser(deps);
    expect(await login(api, deps)).toBe(0);
    expect(deps.sleeps).toEqual([]);
    const revokes = calls.filter((c) => form(c.body).token !== undefined);
    expect(revokes).toHaveLength(1);
    expect(deps.stderr).toEqual([]);
  });

  it.each([404, 405])(
    'says when registration answers %i, as another server would',
    async (status) => {
      const { deps } = setup({
        register: new Response('nope', { status }),
      });
      const open = vi.fn(() => Promise.resolve(true));
      deps.openBrowser = open;
      expect(await login(api, deps)).toBe(1);
      expect(deps.stderr).toEqual([
        `${origin} does not look like a Slingshot admin Worker. Check --api-url.`,
      ]);
      expect(open).not.toHaveBeenCalled();
    },
  );

  it('reports any other registration refusal as it is', async () => {
    const { deps } = setup({
      register: jsonReply(400, { error: 'invalid_client_metadata' }),
    });
    await expect(login(api, deps)).rejects.toThrow(OAuthRequestError);
  });

  it('says when the environment token wins', async () => {
    const { deps, calls } = setup({
      env: { SLINGSHOT_API_TOKEN: 'secret-env' },
    });
    browser(deps);
    expect(await login(api, deps)).toBe(0);
    expect(deps.stderr).toEqual([
      'SLINGSHOT_API_TOKEN is set, so commands use it instead of this sign-in.',
    ]);
    expect(calls.at(-1)?.headers.get('authorization')).toBe(
      'Bearer secret-access-new',
    );
  });

  it('stops when the sign-in is cancelled', async () => {
    const { deps, calls } = setup();
    const opened = browser(deps, { error: 'access_denied' });
    expect(await login(api, deps)).toBe(1);
    expect(deps.stderr).toEqual(['Sign-in was cancelled.']);
    expect(readSession(deps, origin)).toBeNull();
    expect(calls).toHaveLength(1);
    await expectClosed(opened[0] as string);
  });

  it('gives up when nobody comes back', async () => {
    const { deps } = setup();
    let authorize = '';
    deps.openBrowser = (url) => {
      authorize = url;
      return Promise.resolve(true);
    };
    expect(await login(api, deps, 20)).toBe(1);
    expect(deps.stderr).toEqual([NO_SIGN_IN]);
    expect(readSession(deps, origin)).toBeNull();
    await expectClosed(authorize);
  });

  it('closes the listener when the exchange fails', async () => {
    const { deps } = setup({
      token: jsonReply(400, { error: 'invalid_grant' }),
    });
    writeSession(deps, origin, earlier);
    const opened = browser(deps);
    await expect(login(api, deps)).rejects.toThrow(OAuthRequestError);
    expect(readSession(deps, origin)).toEqual(earlier);
    await expectClosed(opened[0] as string);
  });
});

describe('logout', () => {
  it('ends the session and removes it', async () => {
    // a set environment token does not stop a logout
    const { deps, calls } = setup({
      env: { SLINGSHOT_API_TOKEN: 'secret-env' },
      token: revoked(),
    });
    writeSession(deps, origin, earlier);
    expect(await logout(api, deps)).toBe(0);
    expect(form(calls[0]?.body).token).toBe('secret-refresh-old');
    expect(readSession(deps, origin)).toBeNull();
    expect(deps.stdout).toEqual([`Signed out of ${origin}.`]);
    expect(deps.stderr).toEqual([]);
  });

  it('removes the session before it asks the Worker to end it', async () => {
    let atRevoke: Session | null = earlier;
    const { deps } = setup({
      token: () => {
        atRevoke = readSession(deps, origin);
        return revoked();
      },
    });
    writeSession(deps, origin, earlier);
    expect(await logout(api, deps)).toBe(0);
    expect(atRevoke).toBeNull();
  });

  it('retries the revocation', async () => {
    const { deps, calls } = setup({
      token: [jsonReply(429, {}), revoked()],
    });
    writeSession(deps, origin, earlier);
    expect(await logout(api, deps)).toBe(0);
    expect(calls).toHaveLength(2);
    expect(deps.sleeps).toHaveLength(1);
  });

  it('removes the session when the Worker cannot be reached', async () => {
    const { deps } = setup({
      token: () => Promise.reject(new Error('offline')),
    });
    writeSession(deps, origin, earlier);
    expect(await logout(api, deps)).toBe(1);
    expect(readSession(deps, origin)).toBeNull();
    expect(deps.stdout).toEqual([]);
    expect(deps.stderr).toEqual([
      `Removed the sign-in from this computer, but could not end the session at ${origin}. It ends within 30 days.`,
    ]);
  });

  it('does nothing without a session', async () => {
    const { deps, calls } = setup({ env: { SLINGSHOT_API_URL: origin } });
    expect(await logout([], deps)).toBe(0);
    expect(deps.stdout).toEqual([`Not signed in to ${origin}.`]);
    expect(calls).toEqual([]);
  });
});

describe('main', () => {
  it('runs logout', async () => {
    const { deps } = setup();
    expect(await main(['logout', ...api], deps)).toBe(0);
    expect(deps.stdout).toEqual([`Not signed in to ${origin}.`]);
  });
});
