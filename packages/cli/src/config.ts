import { resolve } from 'node:path';
import { parseArgs, type ParseArgsOptionsConfig } from 'node:util';
import { isHostname } from '@andrewconnell/slingshot-core/discovery';
import type { Deps } from './deps.ts';

export const EXIT = {
  ok: 0,
  problems: 1,
  usage: 2,
  rateLimited: 3,
} as const;

/** A mistake in how the command was invoked; exit code 2. */
export class UsageError extends Error {}

/**
 * `parseArgs` in strict mode, with its errors turned into UsageError so
 * a mistyped flag exits 2 with the usage hint.
 */
export function parseOptions<const T extends ParseArgsOptionsConfig>(
  args: string[],
  options: T,
  allowPositionals = false,
) {
  try {
    return parseArgs({ args, options, allowPositionals, strict: true });
  } catch (error) {
    // parseArgs only throws TypeError
    throw new UsageError((error as Error).message);
  }
}

/** A secret from the environment, never from a flag. */
export function readSecret(deps: Deps, name: string): string {
  const value = deps.env[name]?.trim();
  if (value === undefined || value === '') {
    throw new UsageError(`Set ${name} in the environment.`);
  }
  return value;
}

/**
 * A setting that may be absent: the flag wins, then the environment.
 * Values are trimmed and a blank one counts as absent.
 */
export function findSetting(
  deps: Deps,
  flag: string | undefined,
  envName: string,
): string | undefined {
  return flag?.trim() || deps.env[envName]?.trim() || undefined;
}

/** A setting the command cannot do without. */
export function readSetting(
  deps: Deps,
  flag: string | undefined,
  envName: string,
  flagName: string,
): string {
  const value = findSetting(deps, flag, envName);
  if (value === undefined) {
    throw new UsageError(`Pass --${flagName} or set ${envName}.`);
  }
  return value;
}

const API_URL_HELP =
  '--api-url must be an origin such as https://links.example.com';

/** The origin of an https URL (http only for loopback hosts). */
export function parseApiOrigin(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new UsageError(API_URL_HELP);
  }
  const loopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  const schemeOk =
    url.protocol === 'https:' || (url.protocol === 'http:' && loopback);
  if (
    !schemeOk ||
    url.pathname !== '/' ||
    url.search !== '' ||
    url.hash !== '' ||
    url.username !== '' ||
    url.password !== ''
  ) {
    throw new UsageError(API_URL_HELP);
  }
  return url.origin;
}

/**
 * The same rules as the admin API's hostname input, so the CLI and the
 * API agree on what a hostname is. Anything the URL parser would
 * silently drop (a path, credentials, a port) is refused first.
 */
export function parseHostnameArg(value: string): string {
  const bad = new UsageError(`${value} is not a hostname`);
  if (value === '' || /[/\\?#@:\s]/.test(value)) throw bad;
  let hostname: string;
  try {
    hostname = new URL(`https://${value}`).hostname.toLowerCase();
  } catch {
    throw bad;
  }
  if (hostname.endsWith('.')) hostname = hostname.slice(0, -1);
  const last = hostname.slice(hostname.lastIndexOf('.') + 1);
  if (!isHostname(hostname) || /^\d+$/.test(last)) throw bad;
  return hostname;
}

export function archiveDir(deps: Deps, flag: string | undefined): string {
  return resolve(deps.cwd, flag ?? 'slingshot-archive');
}

/** `one` for exactly 1, `many` otherwise. */
export function plural(n: number, one: string, many: string): string {
  return n === 1 ? one : many;
}

/** `--interval-ms`: a whole number of milliseconds, or absent. */
export function readInterval(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value)) {
    throw new UsageError(
      '--interval-ms must be a whole number of milliseconds, 0 or more.',
    );
  }
  return Number(value);
}
