import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { UsageError } from '../src/config.ts';
import { RateLimitedError } from '../src/http.ts';
import { COMMANDS, EXIT, USAGE, main } from '../src/main.ts';
import { shortioFromEnv } from '../src/shortio/client.ts';
import { VERSION } from '../src/version.ts';
import { testDeps } from './helpers/deps.ts';

const help = 'Run "slingshot help" for usage.';

describe('main', () => {
  it.each([[[]], [['help']], [['--help']], [['-h']]])(
    'prints usage for %j',
    async (argv) => {
      const deps = testDeps();
      expect(await main(argv, deps)).toBe(EXIT.ok);
      expect(deps.stdout).toEqual([USAGE]);
    },
  );

  it('prints the package version', async () => {
    const deps = testDeps();
    const pkg = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ) as { version: string };
    expect(await main(['--version'], deps)).toBe(0);
    expect(deps.stdout).toEqual([VERSION]);
    expect(VERSION).toBe(pkg.version);
  });

  it('rejects an unknown command', async () => {
    const deps = testDeps();
    expect(await main(['nope'], deps)).toBe(2);
    expect(deps.stderr).toEqual(['Unknown command: nope', help]);
  });

  it('registers whoami and lists it in the usage text', () => {
    expect(Object.keys(COMMANDS)).toContain('whoami');
    expect(USAGE).toContain('whoami');
  });

  it.each(['login', 'logout'])('registers %s and lists it', (name) => {
    expect(Object.keys(COMMANDS)).toContain(name);
    expect(USAGE).toMatch(new RegExp(`^  ${name} +\\S`, 'm'));
  });

  it('lists verify --discovery in the usage text', () => {
    expect(USAGE).toContain('--discovery for agent records');
  });

  it('registers csv and lists it in the usage text', () => {
    expect(Object.keys(COMMANDS)).toContain('csv');
    expect(USAGE).toContain('  csv             Export links as CSV, dry-run an edited CSV, confirm the plan');
    expect(USAGE).toContain('(csv export --out <file>, csv dry-run <file>, csv confirm <planId> <digest>)');
  });

  it('registers import-links and lists it in the usage text', () => {
    expect(Object.keys(COMMANDS)).toContain('import-links');
    expect(USAGE).toContain('import-links');
  });

  it('runs a known command and returns its result', async () => {
    const deps = testDeps();
    const seen: string[][] = [];
    const commands = {
      demo: (args: string[]) => {
        seen.push(args);
        return Promise.resolve(EXIT.problems);
      },
    };
    expect(await main(['demo', '--x', 'y'], deps, commands)).toBe(1);
    expect(seen).toEqual([['--x', 'y']]);
  });

  it('maps a UsageError to exit 2 with the help line', async () => {
    const deps = testDeps();
    const commands = {
      demo: () => Promise.reject(new UsageError('bad flag')),
    };
    expect(await main(['demo'], deps, commands)).toBe(2);
    expect(deps.stderr).toEqual(['bad flag', help]);
  });

  it('maps any other error to exit 1', async () => {
    const deps = testDeps();
    const commands = {
      demo: () => Promise.reject(new Error('boom')),
    };
    expect(await main(['demo'], deps, commands)).toBe(1);
    expect(deps.stderr).toEqual(['slingshot: boom']);
  });

  it('maps a RateLimitedError to exit 3 with its own message', async () => {
    const deps = testDeps();
    const error = new RateLimitedError('api.short.io', 429, 6);
    const commands = { demo: () => Promise.reject(error) };
    expect(await main(['demo'], deps, commands)).toBe(3);
    expect(deps.stderr).toEqual([error.message]);
  });

  it('reports a thrown non-Error value', async () => {
    const deps = testDeps();
    const commands = {
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
      demo: () => Promise.reject('plain'),
    };
    expect(await main(['demo'], deps, commands)).toBe(1);
    expect(deps.stderr).toEqual(['slingshot: plain']);
  });

  it('does not run inherited object keys as commands', async () => {
    const deps = testDeps();
    expect(await main(['toString'], deps, {})).toBe(2);
    expect(deps.stderr[0]).toBe('Unknown command: toString');
  });
});

describe('main and an error cause', () => {
  it('prints neither the cause nor a key, and writes no file', async () => {
    const deps = testDeps({
      env: { SHORT_IO_API_KEY: 'k_secret' },
      fetch: () =>
        Promise.reject(
          new Error('connect failed https://api.short.io/x?apiKey=k_secret'),
        ),
    });
    const code = await main(['probe'], deps, {
      probe: async (_args, d) => {
        await shortioFromEnv(d).listDomains();
        return 0;
      },
    });
    expect(code).toBe(EXIT.problems);
    expect(deps.stderr).toEqual(['slingshot: could not reach api.short.io']);
    expect(deps.stdout.concat(deps.stderr).join('\n')).not.toContain(
      'k_secret',
    );
    expect(readdirSync(deps.cwd)).toEqual([]);
  });
});
