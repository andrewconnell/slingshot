import type { IBrowserSettings } from 'happy-dom';
import { afterEach, beforeEach, vi } from 'vitest';

// Views make no network request (the MCP Apps default CSP has
// connect-src 'none'), and no view test reaches the network: fetch,
// XHR and happy-dom's own loader record the attempt in blockedRequests
// and throw. A view usually catches that throw (an action shows its
// error notice), so the afterEach below fails any test that left an
// attempt in the list. A test that expects one asserts on the list and
// clears it. vitest.apps.config.mts also disables happy-dom's file
// loading.
export const blockedRequests: string[] = [];

function blocked(what: string): never {
  blockedRequests.push(what);
  throw new Error('network access is blocked in tests');
}

function urlOf(input: unknown): string {
  if (input instanceof Request) return input.url;
  return String(input);
}

// build.test.ts runs in Node's environment, which has no window and no
// happy-dom loader; fetch and XHR are still stubbed there.
if (typeof window !== 'undefined') {
  const settings = (window as unknown as { happyDOM: { settings: IBrowserSettings } }).happyDOM
    .settings;
  settings.fetch.interceptor = {
    beforeAsyncRequest: async ({ request }) => blocked(`happy-dom ${request.url}`),
    beforeSyncRequest: ({ request }) => blocked(`happy-dom ${request.url}`),
  };
}

beforeEach(() => {
  blockedRequests.length = 0;
  vi.stubGlobal('fetch', (input: unknown) => blocked(`fetch ${urlOf(input)}`));
  vi.stubGlobal(
    'XMLHttpRequest',
    class {
      constructor() {
        blocked('XMLHttpRequest');
      }
    },
  );
});

afterEach(() => {
  if (blockedRequests.length === 0) return;
  const attempts = blockedRequests.splice(0).join(', ');
  throw new Error(`a view test tried to reach the network: ${attempts}`);
});
