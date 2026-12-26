import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  plural,
  findSetting,
  readInterval,
  UsageError,
  archiveDir,
  parseApiOrigin,
  parseHostnameArg,
  parseOptions,
  readSecret,
  readSetting,
} from '../src/config.ts';
import { testDeps } from './helpers/deps.ts';

describe('readSecret', () => {
  it('returns the trimmed value', () => {
    const deps = testDeps({ env: { SHORT_IO_API_KEY: '  k  ' } });
    expect(readSecret(deps, 'SHORT_IO_API_KEY')).toBe('k');
  });

  it.each([{}, { SHORT_IO_API_KEY: '' }, { SHORT_IO_API_KEY: '  ' }])(
    'refuses %j',
    (env) => {
      const deps = testDeps({ env });
      expect(() => readSecret(deps, 'SHORT_IO_API_KEY')).toThrow(
        new UsageError('Set SHORT_IO_API_KEY in the environment.'),
      );
    },
  );
});

describe('findSetting', () => {
  it('gives the flag, then the environment, then nothing', () => {
    const deps = testDeps({ env: { SLINGSHOT_API_URL: ' https://e.test ' } });
    expect(findSetting(deps, ' https://f.test ', 'SLINGSHOT_API_URL')).toBe(
      'https://f.test',
    );
    expect(findSetting(deps, '  ', 'SLINGSHOT_API_URL')).toBe(
      'https://e.test',
    );
    expect(findSetting(testDeps(), undefined, 'SLINGSHOT_API_URL')).toBe(
      undefined,
    );
    const blank = testDeps({ env: { SLINGSHOT_API_URL: ' ' } });
    expect(findSetting(blank, '', 'SLINGSHOT_API_URL')).toBe(undefined);
  });
});

describe('readSetting', () => {
  it('falls back to the environment', () => {
    const deps = testDeps({ env: { SLINGSHOT_API_URL: 'https://e.test' } });
    expect(readSetting(deps, undefined, 'SLINGSHOT_API_URL', 'api-url')).toBe(
      'https://e.test',
    );
  });

  it('prefers the flag', () => {
    const deps = testDeps({ env: { SLINGSHOT_API_URL: 'https://e.test' } });
    expect(
      readSetting(deps, 'https://f.test', 'SLINGSHOT_API_URL', 'api-url'),
    ).toBe('https://f.test');
  });

  it('trims the flag and the environment value', () => {
    const deps = testDeps({ env: { SLINGSHOT_API_URL: ' https://e.test ' } });
    expect(
      readSetting(deps, ' https://f.test ', 'SLINGSHOT_API_URL', 'api-url'),
    ).toBe('https://f.test');
    expect(readSetting(deps, undefined, 'SLINGSHOT_API_URL', 'api-url')).toBe(
      'https://e.test',
    );
  });

  it.each(['', '   '])('treats the flag %j as absent', (flag) => {
    const deps = testDeps({ env: { SLINGSHOT_API_URL: 'https://e.test' } });
    expect(readSetting(deps, flag, 'SLINGSHOT_API_URL', 'api-url')).toBe(
      'https://e.test',
    );
  });

  it.each(['', '  '])('refuses a blank flag %j with no environment', (flag) => {
    const deps = testDeps();
    expect(() =>
      readSetting(deps, flag, 'SLINGSHOT_API_URL', 'api-url'),
    ).toThrow(new UsageError('Pass --api-url or set SLINGSHOT_API_URL.'));
  });

  it.each(['', '   '])('refuses a blank environment value %j', (value) => {
    const deps = testDeps({ env: { SLINGSHOT_API_URL: value } });
    expect(() =>
      readSetting(deps, undefined, 'SLINGSHOT_API_URL', 'api-url'),
    ).toThrow(new UsageError('Pass --api-url or set SLINGSHOT_API_URL.'));
  });

  it('refuses when neither is set', () => {
    const deps = testDeps();
    expect(() =>
      readSetting(deps, undefined, 'SLINGSHOT_API_URL', 'api-url'),
    ).toThrow(new UsageError('Pass --api-url or set SLINGSHOT_API_URL.'));
  });
});

describe('parseApiOrigin', () => {
  it.each([
    ['https://links.example.com/', 'https://links.example.com'],
    ['https://links.example.com', 'https://links.example.com'],
    ['http://localhost:8787', 'http://localhost:8787'],
    ['http://127.0.0.1:8787/', 'http://127.0.0.1:8787'],
  ])('accepts %s', (value, origin) => {
    expect(parseApiOrigin(value)).toBe(origin);
  });

  it.each([
    'http://links.example.com',
    'https://links.example.com/api',
    'https://u:p@links.example.com',
    'https://links.example.com/?x=1',
    'https://links.example.com/#x',
    'ftp://x.test',
    'not a url',
  ])('refuses %s', (value) => {
    expect(() => parseApiOrigin(value)).toThrow(
      new UsageError(
        '--api-url must be an origin such as https://links.example.com',
      ),
    );
  });
});

describe('parseHostnameArg', () => {
  it.each([
    ['ACONN.me.', 'aconn.me'],
    ['aka.codedeploygo.live', 'aka.codedeploygo.live'],
    ['bücher.example', 'xn--bcher-kva.example'],
  ])('normalizes %s', (value, hostname) => {
    expect(parseHostnameArg(value)).toBe(hostname);
  });

  it.each([
    '',
    'localhost',
    'a b.com',
    'aconn.me/x',
    'aconn.me\\x',
    'u@aconn.me',
    'aconn.me:8080',
    'aconn.me?x',
    'aconn.me#x',
    '1.2.3.4',
    '%%',
  ])('refuses %j', (value) => {
    expect(() => parseHostnameArg(value)).toThrow(
      new UsageError(`${value} is not a hostname`),
    );
  });
});

describe('archiveDir', () => {
  it('defaults to slingshot-archive under the cwd', () => {
    const deps = testDeps();
    expect(archiveDir(deps, undefined)).toBe(
      resolve(deps.cwd, 'slingshot-archive'),
    );
  });

  it('resolves a flag against the cwd', () => {
    const deps = testDeps();
    expect(archiveDir(deps, 'out')).toBe(resolve(deps.cwd, 'out'));
  });
});

describe('parseOptions', () => {
  const options = {
    'api-url': { type: 'string' },
    force: { type: 'boolean' },
  } as const;

  it('returns the values and positionals', () => {
    const { values, positionals } = parseOptions(
      ['--api-url', 'https://x.test', '--force', 'one'],
      options,
      true,
    );
    expect(values).toEqual({ 'api-url': 'https://x.test', force: true });
    expect(positionals).toEqual(['one']);
  });

  it.each([
    ['an unknown option', ['--nope'], false],
    ['a missing value', ['--api-url'], false],
    ['a positional', ['one'], false],
  ])('turns %s into a UsageError', (_name, args, allow) => {
    expect(() => parseOptions(args, options, allow)).toThrow(UsageError);
  });
});

describe('readInterval', () => {
  it('is undefined when the flag is absent', () => {
    expect(readInterval(undefined)).toBeUndefined();
  });

  it('reads a whole number of milliseconds, 0 included', () => {
    expect(readInterval('0')).toBe(0);
    expect(readInterval('250')).toBe(250);
  });

  it.each(['', 'abc', '-1', '1.5', ' 5'])('rejects %j', (value) => {
    expect(() => readInterval(value)).toThrow(UsageError);
    expect(() => readInterval(value)).toThrow('--interval-ms must be a whole number');
  });
});

describe('plural', () => {
  it('uses the singular only for exactly one', () => {
    expect(plural(1, 'link', 'links')).toBe('link');
    expect(plural(0, 'link', 'links')).toBe('links');
    expect(plural(2, 'link', 'links')).toBe('links');
  });
});
