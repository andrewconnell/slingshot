import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import worker from '../../src/index';
import type { ServiceContext } from '../../src/service/context';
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

// A ServiceContext for an in-process service call (as MCP tools and the
// CSV apply make) that collects what the service hands to waitUntil,
// such as a delayed KV reconcile. A test awaits settle() so no
// background write outlives it.
export function collectingCtx(accountId: string): {
  ctx: ServiceContext;
  promises: Promise<unknown>[];
  settle(): Promise<unknown[]>;
} {
  const promises: Promise<unknown>[] = [];
  const ctx: ServiceContext = {
    env,
    accountId,
    actor: { kind: 'api_token', id: 't' },
    now: new Date(),
    waitUntil: (p) => {
      promises.push(p);
    },
  };
  return { ctx, promises, settle: () => Promise.all(promises) };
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

// Like callApi, for a response that is not JSON: the body is returned
// as text, with a leading byte order mark kept.
export async function callApiText(
  token: string,
  path: string,
): Promise<{ status: number; text: string; headers: Headers }> {
  // the type worker.fetch expects; an inline new Request infers it
  const request: Request<unknown, IncomingRequestCfProperties> = new Request(
    `${ORIGIN}/api${path}`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  const ctx = createExecutionContext();
  const res = await worker.fetch(request, { ...env }, ctx);
  await waitOnExecutionContext(ctx);
  // res.text() would drop a leading byte order mark
  const text = new TextDecoder('utf-8', { fatal: false, ignoreBOM: true }).decode(await res.arrayBuffer());
  return { status: res.status, text, headers: res.headers };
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

// Inserts n links on the account's domain directly, each with the given
// tags, in one batch: tags first (kept if the account has them), then
// the links, then their link_tag pairs. Far faster than n API creates,
// for tests that only need many matching rows. The slugs are seed0 to
// seed<n-1>, so seed a domain once. Returns the link ids.
export async function seedLinks(
  accountId: string,
  domain: string,
  n: number,
  opts: { tags?: string[] } = {},
): Promise<string[]> {
  const found = await env.DB.prepare('SELECT id FROM domain WHERE account_id = ? AND hostname = ?')
    .bind(accountId, domain)
    .first<{ id: string }>();
  if (found === null) {
    throw new Error(`seedLinks: no domain ${domain} in the account`);
  }
  const tags = opts.tags ?? [];
  const now = new Date().toISOString();
  const ids = Array.from({ length: n }, () => crypto.randomUUID());
  await env.DB.batch([
    ...tags.map((name) =>
      env.DB.prepare(
        `INSERT INTO tag (id, account_id, name, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (account_id, name) DO NOTHING`,
      ).bind(crypto.randomUUID(), accountId, name, now),
    ),
    ...ids.map((id, i) =>
      env.DB.prepare(
        `INSERT INTO link (id, domain_id, slug, destination, created_at, updated_at)
         VALUES (?, ?, ?, 'https://www.example.com/', ?, ?)`,
      ).bind(id, found.id, `seed${i}`, now, now),
    ),
    ...ids.flatMap((id) =>
      tags.map((name) =>
        env.DB.prepare(
          `INSERT INTO link_tag (link_id, tag_id)
           SELECT ?, id FROM tag WHERE account_id = ? AND name = ?`,
        ).bind(id, accountId, name),
      ),
    ),
  ]);
  return ids;
}
