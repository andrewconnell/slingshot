import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

function readJson(path: string): Record<string, unknown> {
  const raw: unknown = JSON.parse(
    readFileSync(new URL(path, import.meta.url), 'utf8'),
  );
  return raw as Record<string, unknown>;
}

const pkg = readJson('../package.json');
const root = readJson('../../../package.json');

describe('package.json', () => {
  it('exposes the bundle as the slingshot bin', () => {
    expect(pkg.bin).toEqual({ slingshot: 'dist/slingshot.mjs' });
  });

  it('publishes only dist', () => {
    expect(pkg.files).toEqual(['dist']);
  });

  it('has no runtime dependencies and is not private', () => {
    expect(pkg).not.toHaveProperty('dependencies');
    expect(pkg).not.toHaveProperty('private');
  });

  it('publishes publicly', () => {
    expect(pkg.publishConfig).toEqual({ access: 'public' });
  });

  it('points at the repository and package directory', () => {
    expect(pkg.repository).toEqual({
      type: 'git',
      url: 'git+https://github.com/andrewconnell/slingshot.git',
      directory: 'packages/cli',
    });
  });

  it('requires the same node as the root', () => {
    expect((pkg.engines as { node: string }).node).toBe(
      (root.engines as { node: string }).node,
    );
  });
});
