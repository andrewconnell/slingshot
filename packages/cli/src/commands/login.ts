import { randomBytes } from 'node:crypto';
import { EXIT, parseApiOrigin, parseOptions, readSetting } from '../config.ts';
import type { Deps } from '../deps.ts';
import { CallbackError, startCallback } from '../slingshot/callback.ts';
import { SlingshotClient, envToken } from '../slingshot/client.ts';
import {
  deleteSession,
  readSession,
  writeSession,
} from '../slingshot/credentials.ts';
import {
  authorizeUrl,
  ONCE,
  OAuthRequestError,
  createPkce,
  exchangeCode,
  registerClient,
  revokeSession,
} from '../slingshot/oauth.ts';
import { sessionToken } from '../slingshot/session.ts';

const TIMEOUT_MS = 300000;

// A refused identity never reaches the CLI: the Worker shows its own
// page and does not redirect, so this is all the CLI can say about it.
const NO_SIGN_IN =
  'No sign-in arrived. If the browser said "Sign-in refused", add the identity it shows to CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES, deploy the admin Worker again, then run this command again.';

function readOrigin(deps: Deps, flag: string | undefined): string {
  return parseApiOrigin(
    readSetting(deps, flag, 'SLINGSHOT_API_URL', 'api-url'),
  );
}

export async function login(
  args: string[],
  deps: Deps,
  timeoutMs: number = TIMEOUT_MS,
): Promise<number> {
  const { values } = parseOptions(args, {
    'api-url': { type: 'string' },
    'no-browser': { type: 'boolean' },
  });
  const origin = readOrigin(deps, values['api-url']);
  const state = randomBytes(32).toString('base64url');
  const callback = await startCallback({ state, issuer: origin, timeoutMs });
  try {
    let clientId: string;
    try {
      clientId = await registerClient(deps, origin);
    } catch (error) {
      // no registration endpoint: the URL is some other server
      if (
        !(error instanceof OAuthRequestError) ||
        (error.status !== 404 && error.status !== 405)
      ) {
        throw error;
      }
      deps.err(
        `${origin} does not look like a Slingshot admin Worker. Check --api-url.`,
      );
      return EXIT.problems;
    }
    const { verifier, challenge } = createPkce();
    const { redirectUri } = callback;
    const url = authorizeUrl(origin, {
      clientId,
      redirectUri,
      state,
      challenge,
    });
    if (values['no-browser'] !== true && (await deps.openBrowser(url))) {
      deps.out(
        'Waiting up to 5 minutes for you to sign in in the browser. Press Ctrl-C to stop. If no browser opened, run again with --no-browser.',
      );
    } else {
      deps.out('Open this URL to sign in:');
      deps.out(url);
      deps.out('Waiting up to 5 minutes. Press Ctrl-C to stop.');
    }
    const code = await callback.code;
    const session = await exchangeCode(deps, origin, {
      clientId,
      redirectUri,
      code,
      verifier,
    });
    const earlier = readSession(deps, origin);
    writeSession(deps, origin, session);
    // Best effort: unrevoked, the earlier session still ends on its
    // own. One attempt, so a rate limit cannot stall a finished login.
    if (earlier !== null) {
      await revokeSession(deps, origin, earlier, ONCE).catch(
        () => undefined,
      );
    }
  } catch (error) {
    if (!(error instanceof CallbackError)) throw error;
    deps.err(
      error.reason === 'denied' ? 'Sign-in was cancelled.' : NO_SIGN_IN,
    );
    return EXIT.problems;
  } finally {
    await callback.close();
  }
  if (envToken(deps) !== '') {
    deps.err(
      'SLINGSHOT_API_TOKEN is set, so commands use it instead of this sign-in.',
    );
  }
  // the new session itself, even when the environment token would win
  const token = sessionToken(deps, origin);
  const me = await new SlingshotClient({ apiUrl: origin, token, deps }).me();
  deps.out(`Signed in to ${origin} as account ${me.accountId} (via ${me.via}).`);
  return EXIT.ok;
}

export async function logout(args: string[], deps: Deps): Promise<number> {
  const { values } = parseOptions(args, { 'api-url': { type: 'string' } });
  const origin = readOrigin(deps, values['api-url']);
  const session = readSession(deps, origin);
  if (session === null) {
    deps.out(`Not signed in to ${origin}.`);
    return EXIT.ok;
  }
  // removed first, so stopping a slow revocation leaves no token behind
  deleteSession(deps, origin);
  let ended = true;
  try {
    await revokeSession(deps, origin, session);
  } catch {
    ended = false;
  }
  if (!ended) {
    deps.err(
      `Removed the sign-in from this computer, but could not end the session at ${origin}. It ends within 30 days.`,
    );
    return EXIT.problems;
  }
  deps.out(`Signed out of ${origin}.`);
  return EXIT.ok;
}
