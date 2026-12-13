import { copyFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { build } from 'esbuild';

// Bundle the CLI into one file: core is inlined, so the published
// package has no runtime dependencies.
export async function buildCli(outfile: string): Promise<void> {
  await build({
    entryPoints: [join(import.meta.dirname, 'src/bin.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    outfile,
    banner: { js: '#!/usr/bin/env node' },
    logLevel: 'warning',
  });
  await copyFile(
    join(import.meta.dirname, '../../LICENSE'),
    join(dirname(outfile), 'LICENSE'),
  );
}

if (import.meta.main) {
  await buildCli(join(import.meta.dirname, 'dist/slingshot.mjs'));
}
