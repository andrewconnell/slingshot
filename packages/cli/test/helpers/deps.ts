import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Deps } from '../../src/deps.ts';

export type TestDeps = Deps & {
  stdout: string[];
  stderr: string[];
  sleeps: number[];
};

/**
 * Deps with every outside effect captured: a fresh temp cwd
 * and config directory, output
 * collected into arrays, a sleep that records and resolves at once,
 * and a fixed clock.
 */
export function testDeps(over: Partial<Deps> = {}): TestDeps {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const sleeps: number[] = [];
  return {
    fetch: () => Promise.reject(new Error('unmocked fetch')),
    env: {},
    out: (line) => {
      stdout.push(line);
    },
    err: (line) => {
      stderr.push(line);
    },
    openBrowser: () => Promise.resolve(false),
    sleep: (ms) => {
      sleeps.push(ms);
      return Promise.resolve();
    },
    now: () => new Date('2026-12-12T00:00:00.000Z'),
    cwd: mkdtempSync(join(tmpdir(), 'slingshot-cwd-')),
    configDir: mkdtempSync(join(tmpdir(), 'slingshot-config-')),
    ...over,
    stdout,
    stderr,
    sleeps,
  };
}
