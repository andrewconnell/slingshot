import { beforeEach, vi } from 'vitest';
import { kvTiming } from '../src/service/kv-sync';

// No test waits for the KV retry spacing (1.1 s) or the delayed
// reconcile (10 s). A test that cares when the delay happens calls
// vi.spyOn(kvTiming, 'sleep') again, which returns this same spy;
// restoreMocks resets it after each test.
beforeEach(() => {
  vi.spyOn(kvTiming, 'sleep').mockResolvedValue(undefined);
});
