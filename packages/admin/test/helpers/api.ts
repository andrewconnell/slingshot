import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import worker from '../../src/index';
import { createApiToken } from '../../src/tokens/store';
import { ORIGIN } from './oauth';

// A hostname no other test uses: `<8 hex>.example.net`.
export function freshHost(): string {
  return `${crypto.randomUUID().slice(0, 8)}.example.net`;
}

// A new account with one API token, so each test owns its data.
export async function newAccount(): Promise<{
  accountId: string;
  token: string;
  tokenId: string;
}> {
  const accountId = crypto.randomUUID();
  const now = new Date().toISOString();
  await env.DB.prepare(
    "INSERT INTO account (id, name, created_at, updated_at) VALUES (?, 'test', ?, ?)",
  )
    .bind(accountId, now, now)
    .run();
  const { token, summary } = await createApiToken(env.DB, accountId, 'test', new Date());
  return { accountId, token, tokenId: summary.id };
}

// One request to /api<path> through the whole Worker (host gate, OAuth
// provider, guardApi). Returns after every waitUntil task, such as a
// scheduled KV reconcile, has finished. envOverride replaces bindings,
// for example a failing LINKS or a racingDb.
export async function callApi(
  token: string,
  method: string,
  path: string,
  body?: unknown,
  envOverride?: Partial<Env>,
): Promise<{
  status: number;
  // reason: tests read arbitrary JSON
  body: any;
  headers: Headers;
}> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  // the type worker.fetch expects; an inline new Request infers it
  const request: Request<unknown, IncomingRequestCfProperties> = new Request(
    `${ORIGIN}/api${path}`,
    { method, headers, body: body === undefined ? undefined : JSON.stringify(body) },
  );
  const ctx = createExecutionContext();
  const res = await worker.fetch(request, { ...env, ...envOverride }, ctx);
  await waitOnExecutionContext(ctx);
  const text = await res.text();
  return { status: res.status, body: text === '' ? null : JSON.parse(text), headers: res.headers };
}

// A DB whose first batch() awaits `race` (a concurrent change landing
// between a service's read and its write), then runs the batch. Every
// service write goes through batch(), so this reaches all of them. The
// race runs once, on the first batch only; later batches run plain.
export function racingDb(race: (db: D1Database) => Promise<void>): D1Database {
  let raced = false;
  return {
    prepare: (query: string) => env.DB.prepare(query),
    batch: async (statements: D1PreparedStatement[]) => {
      if (!raced) {
        raced = true;
        await race(env.DB);
      }
      return env.DB.batch(statements);
    },
  } as unknown as D1Database;
}

// Creates a domain through the API and returns its hostname.
export async function createDomainViaApi(
  token: string,
  hostname: string = freshHost(),
): Promise<string> {
  const res = await callApi(token, 'POST', '/domains', { hostname });
  if (res.status !== 201) {
    throw new Error(`createDomainViaApi failed with ${res.status}`);
  }
  return res.body.hostname;
}

// Creates a link through the API and returns the created Link.
export async function createLinkViaApi(
  token: string,
  body: Record<string, unknown>,
  // reason: tests read arbitrary JSON
): Promise<any> {
  const res = await callApi(token, 'POST', '/links', body);
  if (res.status !== 201) {
    throw new Error(`createLinkViaApi failed with ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res.body;
}
