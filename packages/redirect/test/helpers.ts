import { env } from 'cloudflare:workers';
import {
  createExecutionContext,
  waitOnExecutionContext,
} from 'cloudflare:test';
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
