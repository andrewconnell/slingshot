import { vi } from 'vitest';

type Route = (req: Request) => Response | Promise<Response>;

// Replaces global fetch. Route key: "<METHOD> <origin><pathname>", query
// ignored. Any other request throws, so no test reaches the network.
export function mockFetch(routes: Record<string, Route>): { calls: Request[] } {
  const calls: Request[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const req = new Request(input, init);
    calls.push(req);
    const url = new URL(req.url);
    const key = `${req.method} ${url.origin}${url.pathname}`;
    const route = routes[key];
    if (!route) {
      throw new Error(`unmocked fetch: ${key}`);
    }
    return route(req);
  });
  return { calls };
}

// Everything the code under test logged, as one string.
export function captureLogs(): { text(): string } {
  const lines: string[] = [];
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      lines.push(
        args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '),
      );
    });
  }
  return { text: () => lines.join('\n') };
}
