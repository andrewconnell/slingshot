import { env } from 'cloudflare:workers';
import {
  createExecutionContext,
  waitOnExecutionContext,
} from 'cloudflare:test';
import type { LinkOg, UtmKey } from '@andrewconnell/slingshot-core';
import worker from '../src/index';

export interface Counts {
  link: number;
  domain: number;
}

export interface TestEnv {
  env: Env;
  points: AnalyticsEngineDataPoint[];
  queries: Counts;
}

// A hostname no other test shares, so cache and KV state stay apart.
export function freshHost(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(4));
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0'));
  return `${hex.join('')}.example.test`;
}

// The test Env: the real bindings, a fake EVENTS that records data
// points, and a DB that counts the link and domain queries.
export function testEnv(overrides: Partial<Env> = {}): TestEnv {
  const points: AnalyticsEngineDataPoint[] = [];
  const queries: Counts = { link: 0, domain: 0 };
  const db = new Proxy(env.DB, {
    get(target, prop) {
      if (prop === 'prepare') {
        return (sql: string) => {
          if (sql.includes('FROM link')) queries.link += 1;
          else if (sql.includes('FROM domain')) queries.domain += 1;
          return target.prepare(sql);
        };
      }
      const value = Reflect.get(target, prop, target) as unknown;
      return typeof value === 'function'
        ? (value as (...args: unknown[]) => unknown).bind(target)
        : value;
    },
  });
  const testEnv: Env = {
    ...env,
    CLOUDFLARE_WORKER_ADMIN_HOSTNAME: 'links.example.com',
    CLOUDFLARE_WORKER_REDIRECT_VERIFY_HOSTNAME: '',
    EVENTS: {
      writeDataPoint(point?: AnalyticsEngineDataPoint) {
        if (point) points.push(point);
      },
    },
    DB: db,
    ...overrides,
  };
  return { env: testEnv, points, queries };
}

// Runs a request through the Worker's fetch handler and waits for its
// background work.
export async function call(
  url: string,
  init?: RequestInit,
  overrides?: Partial<Env>,
): Promise<{
  res: Response;
  points: AnalyticsEngineDataPoint[];
  queries: Counts;
}> {
  const { env: testedEnv, points, queries } = testEnv(overrides);
  const ctx = createExecutionContext();
  const res = await worker.fetch(
    new Request(url, init) as Request<unknown, IncomingRequestCfProperties>,
    testedEnv,
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return { res, points, queries };
}

const SEED_TIME = '2026-01-01T00:00:00Z';

// Inserts a domain (and the account it needs) straight into D1 and
// returns the domain id. Re-seeding a hostname keeps the first row.
export async function seedDomain(opts: {
  hostname: string;
  rootDestination?: string;
  fallbackUrl?: string;
}): Promise<string> {
  await env.DB.batch([
    env.DB.prepare(
      `INSERT OR IGNORE INTO account (id, name, created_at, updated_at)
       VALUES ('acct-test', 'Test', ?1, ?1)`,
    ).bind(SEED_TIME),
    env.DB.prepare(
      `INSERT OR IGNORE INTO domain (id, account_id, hostname,
         root_destination, fallback_kind, fallback_url, created_at,
         updated_at)
       VALUES (?1, 'acct-test', ?2, ?3, ?4, ?5, ?6, ?6)`,
    ).bind(
      crypto.randomUUID(),
      opts.hostname,
      opts.rootDestination ?? null,
      opts.fallbackUrl === undefined ? 'not-found' : 'redirect',
      opts.fallbackUrl ?? null,
      SEED_TIME,
    ),
  ]);
  const row = await env.DB.prepare(
    'SELECT id FROM domain WHERE hostname = ?1',
  )
    .bind(opts.hostname)
    .first<{ id: string }>();
  return row!.id;
}

// Inserts a link into D1 under an already seeded domain and returns
// the link id.
export async function seedLink(opts: {
  hostname: string;
  slug: string;
  destination: string;
  status?: number;
  title?: string;
  utm?: Partial<Record<UtmKey, string>>;
  startsAt?: string;
  expiresAt?: string;
  expiredDestination?: string;
  og?: LinkOg;
  ogPassthrough?: boolean;
  createdAt?: string;
}): Promise<string> {
  const id = crypto.randomUUID();
  const createdAt = opts.createdAt ?? SEED_TIME;
  await env.DB.prepare(
    `INSERT INTO link (id, domain_id, slug, destination, title, status,
       utm_source, utm_medium, utm_campaign, utm_term, utm_content,
       starts_at, expires_at, expired_destination, og_title,
       og_description, og_image, og_site_name, og_passthrough,
       created_at, updated_at)
     VALUES (?1, (SELECT id FROM domain WHERE hostname = ?2), ?3, ?4, ?5,
       ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19,
       ?20, ?20)`,
  )
    .bind(
      id,
      opts.hostname,
      opts.slug,
      opts.destination,
      opts.title ?? null,
      opts.status ?? 302,
      opts.utm?.source ?? null,
      opts.utm?.medium ?? null,
      opts.utm?.campaign ?? null,
      opts.utm?.term ?? null,
      opts.utm?.content ?? null,
      opts.startsAt ?? null,
      opts.expiresAt ?? null,
      opts.expiredDestination ?? null,
      opts.og?.title ?? null,
      opts.og?.description ?? null,
      opts.og?.image ?? null,
      opts.og?.siteName ?? null,
      opts.ogPassthrough ? 1 : 0,
      createdAt,
    )
    .run();
  return id;
}
