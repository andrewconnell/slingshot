import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Archive } from '../src/archive.ts';

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'slingshot-archive-'));
}

describe('Archive', () => {
  it('joins parts under its directory', () => {
    const dir = tempDir();
    expect(new Archive(dir).path('a', 'b.json')).toBe(join(dir, 'a', 'b.json'));
  });

  it('writes private files in private directories', async () => {
    const dir = join(tempDir(), 'out');
    const archive = new Archive(dir);
    const file = await archive.writeJson(['aconn.me', 'x.json'], { a: 1 });
    expect(file).toBe(join(dir, 'aconn.me', 'x.json'));
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(join(dir, 'aconn.me')).mode & 0o777).toBe(0o700);
    const text = readFileSync(file, 'utf8');
    expect(text).toBe('{\n  "a": 1\n}\n');
    expect(readdirSync(join(dir, 'aconn.me'))).toEqual(['x.json']);
  });

  it('replaces an existing file', async () => {
    const archive = new Archive(tempDir());
    await archive.writeJson(['x.json'], { a: 1 });
    await archive.writeJson(['x.json'], { a: 2 });
    expect(await archive.readJson(['x.json'])).toEqual({ a: 2 });
  });

  it('reads null for a missing file', async () => {
    expect(await new Archive(tempDir()).readJson(['nope.json'])).toBeNull();
  });

  it('reads back what it wrote', async () => {
    const archive = new Archive(tempDir());
    await archive.writeJson(['d', 'x.json'], [1, { b: null }]);
    expect(await archive.readJson(['d', 'x.json'])).toEqual([1, { b: null }]);
  });

  it('refuses a file that is not JSON', async () => {
    const archive = new Archive(tempDir());
    const file = archive.path('bad.json');
    writeFileSync(file, '{');
    await expect(archive.readJson(['bad.json'])).rejects.toThrow(
      `${file} is not valid JSON.`,
    );
  });

  it('passes on any other read failure', async () => {
    const archive = new Archive(tempDir());
    await archive.writeJson(['d', 'x.json'], {});
    // a directory where a file is expected
    await expect(archive.readJson(['d'])).rejects.toThrow('EISDIR');
  });
});

describe('Archive write failures', () => {
  it('leaves no temp file when the rename fails', async () => {
    const dir = tempDir();
    const archive = new Archive(dir);
    await archive.writeJson(['d', 'keep.json'], {});
    // x.json is a non-empty directory, so the rename cannot replace it
    await archive.writeJson(['x.json', 'inner.json'], {});
    await expect(archive.writeJson(['x.json'], {})).rejects.toThrow();
    expect(readdirSync(dir).sort()).toEqual(['d', 'x.json']);
  });
});
