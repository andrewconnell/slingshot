import {
  chmodSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { Deps } from '../deps.ts';
import { isObj, type Obj } from '../json.ts';

/** A signed-in OAuth session with one admin Worker. */
export interface Session {
  clientId: string;
  accessToken: string;
  refreshToken: string;
  /** ISO 8601. */
  expiresAt: string;
}

export function credentialsPath(deps: Deps): string {
  return join(deps.configDir, 'credentials.json');
}

/**
 * The stored sessions by origin, not yet validated. A missing or
 * damaged file holds none, so the user can sign in again over it.
 */
function load(deps: Deps): Obj {
  let text: string;
  try {
    text = readFileSync(credentialsPath(deps), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw error;
  }
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    // the parse error quotes the text, which holds tokens: drop it
    return {};
  }
  if (!isObj(file) || file.version !== 1 || !isObj(file.sessions)) return {};
  return file.sessions;
}

/**
 * Replace the file whole, readable by the user alone. The temp file is
 * per process, so two commands writing at once do not share it.
 */
function save(deps: Deps, sessions: Obj): void {
  mkdirSync(deps.configDir, { recursive: true, mode: 0o700 });
  // mkdir leaves the mode of an existing directory as it was
  chmodSync(deps.configDir, 0o700);
  const file = credentialsPath(deps);
  const tmp = `${file}.tmp-${process.pid}`;
  try {
    // a leftover would keep its own mode, so always create the file
    rmSync(tmp, { force: true });
    const text = JSON.stringify({ version: 1, sessions }, null, 2);
    writeFileSync(tmp, `${text}\n`, { mode: 0o600, flag: 'wx' });
    renameSync(tmp, file);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

export function readSession(deps: Deps, origin: string): Session | null {
  const sessions = load(deps);
  const stored = Object.hasOwn(sessions, origin) ? sessions[origin] : null;
  if (!isObj(stored)) return null;
  const { clientId, accessToken, refreshToken, expiresAt } = stored;
  if (
    typeof clientId !== 'string' ||
    typeof accessToken !== 'string' ||
    typeof refreshToken !== 'string' ||
    typeof expiresAt !== 'string'
  ) {
    return null;
  }
  return { clientId, accessToken, refreshToken, expiresAt };
}

export function writeSession(
  deps: Deps,
  origin: string,
  session: Session,
): void {
  // a computed key is always an own property, even `__proto__`
  save(deps, { ...load(deps), [origin]: session });
}

export function deleteSession(deps: Deps, origin: string): void {
  const sessions = load(deps);
  if (!Object.hasOwn(sessions, origin)) return;
  delete sessions[origin];
  save(deps, sessions);
}
