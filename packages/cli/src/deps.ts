import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';
import { openBrowser } from './browser.ts';

/** Every outside effect the CLI has, injected so tests can fake it. */
export interface Deps {
  fetch(input: string, init?: RequestInit): Promise<Response>;
  env: Readonly<Record<string, string | undefined>>;
  out(line: string): void;
  err(line: string): void;
  sleep(ms: number): Promise<void>;
  /** Whether a browser was started on the URL. */
  openBrowser(url: string): Promise<boolean>;
  now(): Date;
  cwd: string;
  /** Where the CLI keeps what it must remember between commands. */
  configDir: string;
}

/**
 * The user's Slingshot config directory: under `XDG_CONFIG_HOME` when
 * set to an absolute path, else `APPDATA` on Windows, else `~/.config`.
 * The XDG spec says to ignore a relative one, which here would put the
 * tokens under the current directory.
 */
export function configDir(
  env: Deps['env'],
  platform: NodeJS.Platform,
  home: string,
): string {
  const path = platform === 'win32' ? win32 : posix;
  const appData = platform === 'win32' ? env.APPDATA : undefined;
  const xdg = env.XDG_CONFIG_HOME?.trim();
  const base =
    (xdg && path.isAbsolute(xdg) ? xdg : undefined) ||
    appData?.trim() ||
    path.join(home, '.config');
  return path.join(base, 'slingshot');
}

export function defaultDeps(): Deps {
  return {
    // looked up per call so a test can replace the global
    fetch: (input, init) => globalThis.fetch(input, init),
    env: process.env,
    out: (line) => {
      process.stdout.write(`${line}\n`);
    },
    err: (line) => {
      process.stderr.write(`${line}\n`);
    },
    sleep: (ms) =>
      new Promise((resolve) => {
        setTimeout(resolve, ms);
      }),
    openBrowser: (url) => openBrowser(url),
    now: () => new Date(),
    cwd: process.cwd(),
    configDir: configDir(process.env, process.platform, homedir()),
  };
}
