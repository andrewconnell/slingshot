import { timingSafeEqual } from 'node:crypto';
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';

// Fixed text only: nothing from the request is ever written back.
const SIGNED_IN = 'You are signed in. You can close this tab.';
const CANCELLED = 'Sign-in was cancelled. You can close this tab.';

export interface Callback {
  redirectUri: string;
  /**
   * The authorization code, or a CallbackError. Never await it after
   * `close`: closed before an outcome, it stays pending forever.
   */
  code: Promise<string>;
  close(): Promise<void>;
}

export class CallbackError extends Error {
  constructor(readonly reason: 'denied' | 'timeout') {
    super(
      reason === 'denied'
        ? 'Sign-in was cancelled.'
        : 'Timed out waiting for the browser to finish signing in.',
    );
  }
}

function page(
  res: ServerResponse,
  status: number,
  text: string,
  headers: Record<string, string> = {},
): void {
  res.writeHead(status, {
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
    connection: 'close',
    ...headers,
  });
  res.end(`${text}\n`);
}

/** Compares in constant time; timingSafeEqual needs equal lengths. */
function matches(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Listens on a free loopback port for the one redirect that carries
 * this sign-in's `state` and `issuer`. Anything else on this machine
 * can reach the port, so such a request is refused and the wait goes
 * on.
 */
export async function startCallback(opts: {
  state: string;
  issuer: string;
  timeoutMs: number;
}): Promise<Callback> {
  let resolve!: (code: string) => void;
  let reject!: (error: CallbackError) => void;
  const code = new Promise<string>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  // a rejection before the caller awaits must not crash Node
  code.catch(() => undefined);
  let settled = false;
  let timer: NodeJS.Timeout | undefined;
  const settle = (): void => {
    settled = true;
    clearTimeout(timer);
  };

  const handle = (req: IncomingMessage, res: ServerResponse): void => {
    // split by hand: `new URL` throws on some request targets
    // reason: url is always set on a request a server received
    const [path, ...rest] = (req.url as string).split('?');
    if (path !== '/callback') return page(res, 404, 'Not found.');
    if (req.method !== 'GET') {
      return page(res, 405, 'Method not allowed.', { allow: 'GET' });
    }
    const params = new URLSearchParams(rest.join('?'));
    const denied = params.has('error');
    const given = params.get('code');
    if (
      settled ||
      !matches(params.get('state') ?? '', opts.state) ||
      params.get('iss') !== opts.issuer ||
      (!denied && !given)
    ) {
      return page(res, 400, 'This is not the sign-in that is waiting.');
    }
    settle();
    // report only once the page is out, so a close cannot cut it off
    res.once('close', () => {
      if (denied) reject(new CallbackError('denied'));
      // reason: a request that is not denied was checked for a code
      else resolve(given as string);
    });
    page(res, 200, denied ? CANCELLED : SIGNED_IN);
  };

  const server = createServer(handle);
  await new Promise<void>((listening, failed) => {
    server.once('error', failed);
    server.listen(0, '127.0.0.1', listening);
  });
  timer = setTimeout(() => {
    settle();
    reject(new CallbackError('timeout'));
  }, opts.timeoutMs);
  // reason: a TCP server that is listening has an AddressInfo
  const { port } = server.address() as AddressInfo;

  return {
    redirectUri: `http://127.0.0.1:${port}/callback`,
    code,
    close: () =>
      new Promise((closed) => {
        clearTimeout(timer);
        // the callback also runs when the server is already closed
        server.close(() => closed());
        // an open browser connection would keep the process alive
        server.closeAllConnections();
      }),
  };
}
