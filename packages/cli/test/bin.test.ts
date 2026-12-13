import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildCli } from '../build.mts';
import { VERSION } from '../src/version.ts';

let dir: string;
let file: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'slingshot-bin-'));
  file = join(dir, 'slingshot.mjs');
  await buildCli(file);
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('bundle', () => {
  it('starts with the node shebang', () => {
    expect(readFileSync(file, 'utf8').startsWith('#!/usr/bin/env node')).toBe(
      true,
    );
  });

  it('inlines core instead of importing it', () => {
    expect(readFileSync(file, 'utf8')).not.toMatch(
      /from\s*["']@andrewconnell\/slingshot-core/,
    );
  });

  it('ships the LICENSE next to it', () => {
    expect(existsSync(join(dir, 'LICENSE'))).toBe(true);
  });

  it('prints the version', () => {
    const r = spawnSync(process.execPath, [file, '--version'], {
      encoding: 'utf8',
    });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe(`${VERSION}\n`);
  });

  it('exits 2 for an unknown command', () => {
    const r = spawnSync(process.execPath, [file, 'nope'], {
      encoding: 'utf8',
    });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('Unknown command: nope');
  });
});
