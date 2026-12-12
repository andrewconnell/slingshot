import { afterEach, describe, expect, it, vi } from 'vitest';
import { USAGE, main } from '../src/main.ts';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('main', () => {
  it('prints usage and returns 0', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    expect(main([])).toBe(0);
    expect(log).toHaveBeenCalledWith(USAGE);
  });
});
