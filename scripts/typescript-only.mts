// The TypeScript-only rule (.claude/rules/TYPESCRIPT.md, ADR 0005):
// git may track no JavaScript except what ALLOWLIST names, each entry
// with a reason. scripts/typescript-only.test.mts enforces it under
// `npm run test:scripts`, which runs on every PR and push to main.
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

export interface AllowlistEntry {
  readonly glob: string;
  readonly reason: string;
}

export interface GuardResult {
  readonly unlisted: string[];
  readonly stale: AllowlistEntry[];
}

// Globs are git `:(glob)` pathspecs, relative to the repo root: `**/`
// matches zero or more directories, and there is no brace expansion,
// so each extension needs its own entry. The live test fails on an
// entry that no longer covers any JavaScript, so delete an entry when
// its file converts.
export const ALLOWLIST: readonly AllowlistEntry[] = [];

const JAVASCRIPT = /\.(?:js|mjs|cjs|jsx)$/i;

export function isJavaScript(path: string): boolean {
  return JAVASCRIPT.test(path);
}

export function checkJavaScript(
  jsFiles: readonly string[],
  matchesFor: (glob: string) => readonly string[],
  allowlist: readonly AllowlistEntry[],
): GuardResult {
  const remaining = new Set(jsFiles);
  const stale: AllowlistEntry[] = [];
  for (const entry of allowlist) {
    const covered = matchesFor(entry.glob).filter(isJavaScript);
    if (covered.length === 0) stale.push(entry);
    for (const path of covered) remaining.delete(path);
  }
  return { unlisted: [...remaining].sort(), stale };
}

// scripts/ sits one level below the root, so this holds no matter
// which directory node was started from.
export const REPO_ROOT: string = resolve(import.meta.dirname, '..');

// -z keeps paths verbatim: without it git C-quotes any path holding a
// space, quote or non-ASCII byte (core.quotePath), and the quoted form
// matches nothing.
export function gitLsFiles(
  pathspecs: readonly string[],
  cwd: string = REPO_ROOT,
): string[] {
  const out = execFileSync(
    'git',
    ['-C', cwd, 'ls-files', '-z', '--', ...pathspecs.map((p) => `:(glob)${p}`)],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  return out.split('\0').filter((path) => path.length > 0);
}

// CLI: `node scripts/typescript-only.mts` lists tracked JavaScript
// outside ALLOWLIST and stale ALLOWLIST entries, and exits 1 on either.
if (import.meta.main) {
  const jsFiles = gitLsFiles(['**']).filter(isJavaScript);
  const { unlisted, stale } = checkJavaScript(
    jsFiles,
    (glob) => gitLsFiles([glob]),
    ALLOWLIST,
  );
  for (const path of unlisted) console.error(`unlisted JavaScript: ${path}`);
  for (const { glob } of stale) console.error(`stale ALLOWLIST entry: ${glob}`);
  process.exitCode = unlisted.length > 0 || stale.length > 0 ? 1 : 0;
}
