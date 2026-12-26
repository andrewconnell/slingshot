import type { Deps } from '../deps.ts';
import {
  deleteSession,
  readSession,
  writeSession,
  type Session,
} from './credentials.ts';
import { OAuthRequestError, refreshSession } from './oauth.ts';

/** Where the API client gets its bearer token. */
export interface TokenSource {
  readonly kind: 'token' | 'session';
  get(): Promise<string>;
  /** A token to try in place of a refused one, or null without one. */
  renew(rejected: string): Promise<string | null>;
}

export function staticToken(token: string): TokenSource {
  return {
    kind: 'token',
    get: () => Promise.resolve(token),
    renew: () => Promise.resolve(null),
  };
}

/** The stored sign-in is gone; every later request would fail too. */
export class SessionEndedError extends Error {}

// The refusals that only a new sign-in cures. The Worker drops a client
// registration after 90 days, and then answers invalid_client.
const ENDING_CODES = new Set(['invalid_grant', 'invalid_client']);

// An access token this close to its end is refreshed before use, so it
// does not expire on the way.
const MARGIN_MS = 60000;

/**
 * The stored session of one origin, refreshed as needed. The file is
 * read on every call, because other commands write it too.
 *
 * Two processes can store their refreshes in the other order than the
 * Worker made them, which leaves a superseded token and costs one new
 * sign-in. That is accepted: there is no lock.
 */
export function sessionToken(deps: Deps, origin: string): TokenSource {
  let pending: Promise<string> | null = null;

  const ended = () =>
    new SessionEndedError(
      `Your sign-in to ${origin} has ended. Run "slingshot login --api-url ${origin}" again.`,
    );

  const stored = (): Session => {
    const session = readSession(deps, origin);
    if (session === null) throw ended();
    return session;
  };

  // false for a date that does not parse
  const usable = (session: Session) =>
    Date.parse(session.expiresAt) - deps.now().getTime() > MARGIN_MS;

  async function exchange(used: Session): Promise<string> {
    let next: Session;
    try {
      next = await refreshSession(deps, origin, used);
    } catch (error) {
      if (
        !(error instanceof OAuthRequestError) ||
        !ENDING_CODES.has(error.code)
      ) {
        throw error;
      }
      const now = stored();
      // another command refreshed first and holds the live token
      if (now.refreshToken !== used.refreshToken) return now.accessToken;
      deleteSession(deps, origin);
      throw ended();
    }
    // a logout during the request must not be undone
    const now = stored();
    // a login during it registered a new client, whose session stays
    if (now.clientId !== used.clientId) return now.accessToken;
    writeSession(deps, origin, next);
    return next.accessToken;
  }

  // requests that need a new token at once share one refresh
  const refresh = (session: Session) =>
    (pending ??= exchange(session).finally(() => {
      pending = null;
    }));

  return {
    kind: 'session',
    async get() {
      const session = stored();
      return usable(session) ? session.accessToken : refresh(session);
    },
    async renew(rejected) {
      const session = stored();
      // another command may have replaced the refused token already
      return session.accessToken !== rejected && usable(session)
        ? session.accessToken
        : refresh(session);
    },
  };
}
