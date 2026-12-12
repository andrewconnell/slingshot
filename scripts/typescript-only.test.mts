// Guards the TypeScript-only rule (.claude/rules/TYPESCRIPT.md, ADR
// 0005): git may track no JavaScript outside ALLOWLIST, and every
// ALLOWLIST entry must still cover at least one JavaScript file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  ALLOWLIST,
  REPO_ROOT,
  checkJavaScript,
  gitLsFiles,
  isJavaScript,
  type AllowlistEntry,
} from './typescript-only.mts';

test('isJavaScript flags every JavaScript extension, any case', () => {
  const cases: Array<[string, boolean]> = [
    ['a.js', true],
    ['dir/a.mjs', true],
    ['a.cjs', true],
    ['a.jsx', true],
    ['LEGACY.JS', true],
    ['a.Mjs', true],
    ['a.ts', false],
    ['a.mts', false],
    ['a.cts', false],
    ['a.d.ts', false],
    ['a.json', false],
    ['a.jsonc', false],
    ['a.js.map', false],
    ['js', false],
    ['a b.mjs', true],
  ];
  for (const [path, expected] of cases) {
    assert.equal(isJavaScript(path), expected, path);
  }
});

const entry = (glob: string): AllowlistEntry => ({ glob, reason: 'test' });

test('checkJavaScript reports JavaScript no entry covers', () => {
  const matches: Record<string, string[]> = { 'docs/**': ['docs/a.js'] };
  const result = checkJavaScript(
    ['docs/a.js', 'scripts/b.mjs'],
    (glob) => matches[glob] ?? [],
    [entry('docs/**')],
  );
  assert.deepEqual(result.unlisted, ['scripts/b.mjs']);
  assert.deepEqual(result.stale, []);
});

test('checkJavaScript passes when every file is covered', () => {
  const result = checkJavaScript(
    ['docs/a.js'],
    () => ['docs/a.js'],
    [entry('docs/**')],
  );
  assert.deepEqual(result, { unlisted: [], stale: [] });
});

test('checkJavaScript counts a file covered by two entries once', () => {
  const result = checkJavaScript(
    ['infra/x/a.js'],
    () => ['infra/x/a.js'],
    [entry('infra/**'), entry('infra/x/**')],
  );
  assert.deepEqual(result, { unlisted: [], stale: [] });
});

test('checkJavaScript reports an entry that covers no JavaScript', () => {
  // The state after a unit converts: its glob still matches the new
  // .ts files, but no JavaScript. The entry must then be deleted.
  const converted = entry('infra/az-acr-aca/**');
  const result = checkJavaScript(
    [],
    () => ['infra/az-acr-aca/scripts/cidr.mts'],
    [converted],
  );
  assert.deepEqual(result.unlisted, []);
  assert.deepEqual(result.stale, [converted]);
});

test('gitLsFiles lists paths verbatim, without quoting', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ts-only-'));
  try {
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', dir, ...args], { stdio: 'ignore' });
    git('init', '-q');
    writeFileSync(join(dir, 'a b.mjs'), '');
    writeFileSync(join(dir, 'café.js'), '');
    writeFileSync(join(dir, 'keep.mts'), '');
    git('add', '.');
    assert.deepEqual(
      gitLsFiles(['*.js', '*.mjs'], dir).sort(),
      ['a b.mjs', 'café.js'],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('REPO_ROOT is the repository root, wherever the test runs from', () => {
  const top = execFileSync('git', ['rev-parse', '--show-toplevel'], {
    cwd: import.meta.dirname,
    encoding: 'utf8',
  }).trim();
  assert.equal(REPO_ROOT, top);
});

test('every ALLOWLIST entry has a reason', () => {
  for (const { glob, reason } of ALLOWLIST) {
    assert.ok(reason.trim().length > 0, `${glob} has no reason`);
  }
});

test('the repository tracks no JavaScript outside ALLOWLIST', () => {
  const jsFiles = gitLsFiles(['**']).filter(isJavaScript);
  const { unlisted, stale } = checkJavaScript(
    jsFiles,
    (glob) => gitLsFiles([glob]),
    ALLOWLIST,
  );
  assert.deepEqual(
    unlisted,
    [],
    'Convert these to TypeScript (.claude/rules/TYPESCRIPT.md), or ' +
      'add an ALLOWLIST entry with a reason in ' +
      'scripts/typescript-only.mts:\n  ' + unlisted.join('\n  '),
  );
  assert.deepEqual(
    stale.map((e) => e.glob),
    [],
    'These ALLOWLIST entries cover no JavaScript any more; delete ' +
      'them from scripts/typescript-only.mts.',
  );
});
