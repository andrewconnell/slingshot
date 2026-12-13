import { beforeEach, vi } from 'vitest';

// Tests never reach the network: every CLI test injects fakeFetch
// through Deps, and anything that reaches the global fetch fails.
beforeEach(() => {
  vi.stubGlobal('fetch', () => {
    throw new Error('network access is blocked in tests');
  });
});
