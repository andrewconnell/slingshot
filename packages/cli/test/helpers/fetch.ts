import type { Deps } from '../../src/deps.ts';

export type Reply = Response | (() => Response | Promise<Response>);

export interface RecordedCall {
  method: string;
  url: string;
  headers: Headers;
  body: string | null;
}

export function jsonReply(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

/**
 * A fetch stub keyed by `<METHOD> <url>` (the exact URL, query
 * included). An array of replies is served in order and the last one
 * repeats. An unmatched request throws.
 */
export function fakeFetch(routes: Record<string, Reply | Reply[]>): {
  fetch: Deps['fetch'];
  calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const served = new Map<string, number>();
  const fetch: Deps['fetch'] = async (input, init) => {
    const method = (init?.method ?? 'GET').toUpperCase();
    const key = `${method} ${input}`;
    const body = init?.body;
    calls.push({
      method,
      url: input,
      headers: new Headers(init?.headers),
      body: typeof body === 'string' ? body : null,
    });
    const route = Object.hasOwn(routes, key) ? routes[key] : undefined;
    if (route === undefined) throw new Error(`unmocked request: ${key}`);
    let reply: Reply;
    if (Array.isArray(route)) {
      const index = served.get(key) ?? 0;
      served.set(key, index + 1);
      reply = route[Math.min(index, route.length - 1)] as Reply;
    } else {
      reply = route;
    }
    return typeof reply === 'function' ? await reply() : reply.clone();
  };
  return { fetch, calls };
}

/**
 * A reply whose headers arrive but whose body then fails with `error`,
 * as a dropped connection or a timeout does while the body streams.
 */
export function brokenBodyReply(
  status: number,
  error: unknown,
  headers: Record<string, string> = {},
): Reply {
  return () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.error(error);
        },
      }),
      { status, headers },
    );
}
