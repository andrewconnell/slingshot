import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultDeps } from '../src/deps.ts';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('defaultDeps', () => {
  it('writes out lines to stdout', () => {
    const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    defaultDeps().out('x');
    expect(write).toHaveBeenCalledWith('x\n');
  });

  it('writes err lines to stderr', () => {
    const write = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    defaultDeps().err('x');
    expect(write).toHaveBeenCalledWith('x\n');
  });

  it('sleeps, tells the time and reports the cwd', async () => {
    const deps = defaultDeps();
    await expect(deps.sleep(0)).resolves.toBeUndefined();
    expect(deps.now()).toBeInstanceOf(Date);
    expect(deps.cwd).toBe(process.cwd());
    expect(deps.env).toBe(process.env);
  });

  it('uses the global fetch at call time', async () => {
    const original = globalThis.fetch;
    const stub = vi.fn(() => Promise.resolve(new Response('ok')));
    globalThis.fetch = stub as unknown as typeof fetch;
    try {
      const res = await defaultDeps().fetch('https://example.test/');
      expect(await res.text()).toBe('ok');
      expect(stub).toHaveBeenCalledOnce();
    } finally {
      globalThis.fetch = original;
    }
  });
});
