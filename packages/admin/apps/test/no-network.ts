import type { IBrowserSettings } from 'happy-dom';
import { beforeEach, vi } from 'vitest';

// Views make no network request (the MCP Apps default CSP has
// connect-src 'none'), and no view test reaches the network: fetch and
// XHR throw, and happy-dom's own loader records and refuses any request
// it would make. vitest.apps.config.mts also disables its file loading.
export const blockedRequests: string[] = [];

function blocked(): never {
  throw new Error('network access is blocked in tests');
}

const settings = (window as unknown as { happyDOM: { settings: IBrowserSettings } }).happyDOM
  .settings;
settings.fetch.interceptor = {
  beforeAsyncRequest: async ({ request }) => {
    blockedRequests.push(request.url);
    blocked();
  },
  beforeSyncRequest: ({ request }) => {
    blockedRequests.push(request.url);
    blocked();
  },
};

beforeEach(() => {
  blockedRequests.length = 0;
  vi.stubGlobal('fetch', blocked);
  vi.stubGlobal(
    'XMLHttpRequest',
    class {
      constructor() {
        blocked();
      }
    },
  );
});
