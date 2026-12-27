import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  credentialsPath,
  deleteSession,
  readSession,
  writeSession,
  type Session,
} from '../src/slingshot/credentials.ts';
import { testDeps } from './helpers/deps.ts';

// real file system, with a rename that one test can make fail
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, renameSync: vi.fn(fs.renameSync) };
});

const A = 'https://a.example';
const B = 'https://b.example';

function session(name: string): Session {
  return {
    clientId: `client-${name}`,
    accessToken: `access-${name}`,
    refreshToken: `refresh-${name}`,
    expiresAt: '2026-12-12T01:00:00.000Z',
  };
}

const mode = (path: string): number => statSync(path).mode & 0o777;

describe('credentials', () => {
  it('lives in credentials.json in the config directory', () => {
    const deps = testDeps();
    expect(credentialsPath(deps)).toBe(
      join(deps.configDir, 'credentials.json'),
    );
  });

  it('reads back what it wrote', () => {
    const deps = testDeps();
    expect(readSession(deps, A)).toBeNull();
    writeSession(deps, A, session('a'));
    expect(readSession(deps, A)).toEqual(session('a'));
    expect(readSession(deps, B)).toBeNull();
    expect(JSON.parse(readFileSync(credentialsPath(deps), 'utf8'))).toEqual({
      version: 1,
      sessions: { [A]: session('a') },
    });
  });

  it('replaces the session of the same origin', () => {
    const deps = testDeps();
    writeSession(deps, A, session('old'));
    writeSession(deps, A, session('new'));
    expect(readSession(deps, A)).toEqual(session('new'));
  });

  it('keeps the other origins', () => {
    const deps = testDeps();
    writeSession(deps, A, session('a'));
    writeSession(deps, B, session('b'));
    expect(readSession(deps, A)).toEqual(session('a'));
    deleteSession(deps, A);
    expect(readSession(deps, A)).toBeNull();
    expect(readSession(deps, B)).toEqual(session('b'));
  });

  it('leaves the file alone when the origin has no session', () => {
    const deps = testDeps();
    writeSession(deps, A, session('a'));
    const before = statSync(credentialsPath(deps)).ino;
    deleteSession(deps, B);
    expect(statSync(credentialsPath(deps)).ino).toBe(before);
  });

  it('treats an origin like a prototype key as any other key', () => {
    const deps = testDeps();
    writeSession(deps, A, session('a'));
    for (const key of ['__proto__', 'constructor', 'toString']) {
      expect(readSession(deps, key)).toBeNull();
      writeSession(deps, key, session(key));
      expect(readSession(deps, key)).toEqual(session(key));
      deleteSession(deps, key);
      expect(readSession(deps, key)).toBeNull();
    }
    expect(readSession(deps, A)).toEqual(session('a'));
  });

  it.skipIf(process.platform === 'win32')('is private to the user', () => {
    const deps = testDeps();
    deps.configDir = join(deps.configDir, 'slingshot');
    writeSession(deps, A, session('a'));
    expect(mode(credentialsPath(deps))).toBe(0o600);
    expect(mode(deps.configDir)).toBe(0o700);

    chmodSync(credentialsPath(deps), 0o644);
    chmodSync(deps.configDir, 0o755);
    writeSession(deps, A, session('b'));
    expect(mode(credentialsPath(deps))).toBe(0o600);
    expect(mode(deps.configDir)).toBe(0o700);
  });

  it.skipIf(process.platform === 'win32')(
    'does not reuse a temp file left with a looser mode',
    () => {
      const deps = testDeps();
      const stale = `${credentialsPath(deps)}.tmp-${process.pid}`;
      writeFileSync(stale, 'x');
      chmodSync(stale, 0o644);
      writeSession(deps, A, session('a'));
      expect(mode(credentialsPath(deps))).toBe(0o600);
    },
  );

  it('leaves no temp file', () => {
    const deps = testDeps();
    writeSession(deps, A, session('a'));
    writeSession(deps, B, session('b'));
    expect(readdirSync(deps.configDir)).toEqual(['credentials.json']);
  });

  it('leaves no temp file when the rename fails', () => {
    const deps = testDeps();
    writeSession(deps, A, session('a'));
    vi.mocked(renameSync).mockImplementationOnce(() => {
      throw new Error('rename failed');
    });
    expect(() => writeSession(deps, A, session('b'))).toThrow(
      'rename failed',
    );
    expect(readdirSync(deps.configDir)).toEqual(['credentials.json']);
    expect(readSession(deps, A)).toEqual(session('a'));
  });

  const good = session('a');
  it.each([
    ['an empty file', ''],
    ['truncated JSON', '{'],
    ['an array', '[]'],
    ['another version', '{"version":2,"sessions":{}}'],
    ['no sessions', '{"version":1}'],
    ['a session that is not an object', `{"version":1,"sessions":{"${A}":1}}`],
    [
      'a session with a missing field',
      JSON.stringify({
        version: 1,
        sessions: { [A]: { ...good, refreshToken: undefined } },
      }),
    ],
    [
      'a session with a field that is not a string',
      JSON.stringify({
        version: 1,
        sessions: { [A]: { ...good, expiresAt: 1 } },
      }),
    ],
  ])('treats %s as signed out', (_, text) => {
    const deps = testDeps();
    writeFileSync(credentialsPath(deps), text);
    expect(readSession(deps, A)).toBeNull();
    writeSession(deps, A, session('b'));
    expect(readSession(deps, A)).toEqual(session('b'));
  });

  it('does nothing when deleting and there is no file', () => {
    const deps = testDeps();
    deps.configDir = join(deps.configDir, 'slingshot');
    deleteSession(deps, A);
    expect(existsSync(deps.configDir)).toBe(false);
  });

  it('rethrows a read error that is not a missing file', () => {
    const deps = testDeps();
    mkdirSync(credentialsPath(deps));
    expect(() => readSession(deps, A)).toThrow('EISDIR');
  });
});
