import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { browserCommand, openBrowser } from '../src/browser.ts';

// no test may start a real process: it would open a browser
vi.mock('node:child_process', () => ({ spawn: vi.fn() }));

const url = 'https://links.example.com/authorize?state=s&code_challenge=c';

beforeEach(() => {
  vi.mocked(spawn).mockReset();
});

/** A spawned child that emits `event` once the caller is listening. */
function child(event: 'spawn' | 'error') {
  const fake = Object.assign(new EventEmitter(), { unref: vi.fn() });
  vi.mocked(spawn).mockImplementation(() => {
    queueMicrotask(() => fake.emit(event, new Error('ENOENT')));
    return fake as unknown as ChildProcess;
  });
  return fake;
}

describe('browserCommand', () => {
  it.each([
    ['darwin', 'open', [url]],
    ['win32', 'rundll32', ['url.dll,FileProtocolHandler', url]],
    ['linux', 'xdg-open', [url]],
    ['freebsd', 'xdg-open', [url]],
  ] as const)('opens a URL on %s', (platform, file, args) => {
    expect(browserCommand(platform, url)).toEqual({ file, args });
  });
});

describe('openBrowser', () => {
  it('is true once the process starts, and lets it go', async () => {
    const fake = child('spawn');
    expect(await openBrowser(url, 'darwin')).toBe(true);
    expect(fake.unref).toHaveBeenCalledOnce();
    // exactly these options: detached, silent and never a shell
    expect(vi.mocked(spawn).mock.calls).toEqual([
      ['open', [url], { detached: true, stdio: 'ignore' }],
    ]);
  });

  it('is false when the program cannot be run', async () => {
    child('error');
    expect(await openBrowser(url, 'linux')).toBe(false);
  });

  it('is false when spawn throws', async () => {
    vi.mocked(spawn).mockImplementation(() => {
      throw new Error('EMFILE');
    });
    expect(await openBrowser(url)).toBe(false);
  });
});
