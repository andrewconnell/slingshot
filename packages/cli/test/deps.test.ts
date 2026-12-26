import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openBrowser } from '../src/browser.ts';
import { configDir, defaultDeps } from '../src/deps.ts';

// a real call would open a browser
vi.mock('../src/browser.ts', () => ({
  openBrowser: vi.fn(() => Promise.resolve(true)),
}));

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
    expect(deps.configDir).toBe(
      configDir(process.env, process.platform, homedir()),
    );
  });

  it('opens a URL in the browser', async () => {
    await expect(defaultDeps().openBrowser('https://x.test/')).resolves.toBe(
      true,
    );
    expect(openBrowser).toHaveBeenCalledWith('https://x.test/');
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

describe('configDir', () => {
  it.each(['darwin', 'linux'] as const)('follows XDG on %s', (platform) => {
    const home = '/home/u';
    expect(configDir({ XDG_CONFIG_HOME: '/x' }, platform, home)).toBe(
      posix.join('/x', 'slingshot'),
    );
    for (const env of [{}, { XDG_CONFIG_HOME: '  ' }]) {
      expect(configDir(env, platform, home)).toBe(
        '/home/u/.config/slingshot',
      );
    }
  });

  it.each([
    ['linux', {}, '/home/u', '/home/u/.config/slingshot'],
    [
      'win32',
      { APPDATA: 'C:\\Data' },
      'C:\\Users\\u',
      'C:\\Data\\slingshot',
    ],
  ] as const)(
    'ignores a relative XDG_CONFIG_HOME on %s',
    (platform, env, home, expected) => {
      for (const XDG_CONFIG_HOME of ['.', 'config', '~/.config']) {
        expect(
          configDir({ ...env, XDG_CONFIG_HOME }, platform, home),
        ).toBe(expected);
      }
    },
  );

  it('takes XDG_CONFIG_HOME over APPDATA on win32', () => {
    const env = { XDG_CONFIG_HOME: 'D:\\xdg', APPDATA: 'C:\\Data' };
    expect(configDir(env, 'win32', 'C:\\Users\\u')).toBe('D:\\xdg\\slingshot');
  });

  it('ignores APPDATA off Windows', () => {
    expect(configDir({ APPDATA: '/a' }, 'linux', '/home/u')).toBe(
      '/home/u/.config/slingshot',
    );
  });

  it('uses APPDATA on win32, and falls back to the home', () => {
    const home = 'C:\\Users\\u';
    const appData = 'C:\\Users\\u\\AppData\\Roaming';
    expect(configDir({ APPDATA: appData }, 'win32', home)).toBe(
      win32.join(appData, 'slingshot'),
    );
    for (const env of [{}, { APPDATA: '' }]) {
      expect(configDir(env, 'win32', home)).toBe(
        'C:\\Users\\u\\.config\\slingshot',
      );
    }
  });
});
