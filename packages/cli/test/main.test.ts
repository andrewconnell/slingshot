import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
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

describe('entry point', () => {
  it('runs main when node executes the file', () => {
    const entry = fileURLToPath(new URL('../src/main.ts', import.meta.url));
    const r = spawnSync(process.execPath, [entry], { encoding: 'utf8' });
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(`${USAGE}\n`);
  });
});
