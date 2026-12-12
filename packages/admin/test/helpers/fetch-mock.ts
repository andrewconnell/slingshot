import { vi } from "vitest";

type Route = (req: Request) => Response | Promise<Response>;

// Replaces global fetch. Route key: "<METHOD> <origin><pathname>", query
// ignored. Any other request throws and is recorded in `unmatched`, so
// no test reaches the network and a test can assert nothing slipped by.
export function mockFetch(routes: Record<string, Route>): {
  calls: Request[];
  unmatched: string[];
} {
  const calls: Request[] = [];
  const unmatched: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const req = new Request(input, init);
    calls.push(req);
    const url = new URL(req.url);
    const key = `${req.method} ${url.origin}${url.pathname}`;
    const route = routes[key];
    if (!route) {
      unmatched.push(key);
      throw new Error(`unmocked fetch: ${key}`);
    }
    return route(req);
  });
  return { calls, unmatched };
}

// Errors render with name, message, stack and the whole cause chain, so
// a secret inside an Error cannot hide from the assertions.
function render(value: unknown): string {
  if (value instanceof Error) {
    const parts = [`${value.name}: ${value.message}`, value.stack ?? ""];
    if (value.cause !== undefined) {
      parts.push(`cause: ${render(value.cause)}`);
    }
    return parts.join("\n");
  }
  if (typeof value === "string") {
    return value;
  }
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

// Everything the code under test logged, as one string.
export function captureLogs(): { text(): string } {
  const lines: string[] = [];
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      lines.push(args.map(render).join(" "));
    });
  }
  return { text: () => lines.join("\n") };
}
