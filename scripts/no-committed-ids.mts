// The no-committed-ids guard. This repo is public, so no Cloudflare
// instance value may sit in a tracked packages/*/wrangler.* file: no
// account_id, no routes, no zone_name, and D1 and KV ids stay
// PLACEHOLDER_SET_BY_BOOTSTRAP. The bootstrap script fills them in on
// the owner's machine. scripts/no-committed-ids.test.mts runs the
// guard under `npm run test:scripts`; `node scripts/no-committed-ids.mts`
// runs it alone.
//
// Line scanner on purpose: no TOML parser dependency. It reads TOML
// (wrangler.toml) and JSONC (wrangler.jsonc, wrangler.json) keys.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export type ViolationReason =
  | 'account_id'
  | 'routes'
  | 'zone_name'
  | 'database_id'
  | 'kv_id';

export interface Violation {
  file: string;
  /** 1-based. */
  line: number;
  reason: ViolationReason;
}

export const PLACEHOLDER = 'PLACEHOLDER_SET_BY_BOOTSTRAP';

// A key at the start of a TOML line (`key =`) or a JSONC line
// (`"key":`), capturing the key and the rest of the line.
const KEY = /^\s*"?([A-Za-z_][A-Za-z0-9_]*)"?\s*[=:]\s*(.*)$/;
const TABLE = /^\s*\[\[?\s*([A-Za-z0-9_.-]+)\s*\]\]?\s*$/;

function isPlaceholder(rest: string): boolean {
  const m = rest.match(/^"([^"]*)"/);
  return m !== null && m[1] === PLACEHOLDER;
}

function depthChange(s: string): number {
  let d = 0;
  for (const ch of s) {
    if (ch === '[') d++;
    else if (ch === ']') d--;
  }
  return d;
}

export function scanText(file: string, text: string): Violation[] {
  const out: Violation[] = [];
  // TOML: the current [table] or [[table]] header.
  let table = '';
  // JSONC: bracket depth inside the "kv_namespaces" array, 0 outside.
  let kvDepth = 0;
  text.split('\n').forEach((raw, i) => {
    const line = i + 1;
    const trimmed = raw.trim();
    if (trimmed.startsWith('#') || trimmed.startsWith('//')) return;
    const add = (reason: ViolationReason) => out.push({ file, line, reason });

    const t = raw.match(TABLE);
    if (t) {
      table = t[1] as string;
      if (table === 'routes' || table.startsWith('routes.')) add('routes');
      return;
    }

    const k = raw.match(KEY);
    if (!k) {
      if (kvDepth > 0) kvDepth += depthChange(raw);
      return;
    }
    const key = k[1] as string;
    const rest = (k[2] as string).trim();
    const inKv = table === 'kv_namespaces' || kvDepth > 0;

    if (key === 'account_id') add('account_id');
    else if (key === 'routes' || key === 'route') add('routes');
    else if (key === 'zone_name') add('zone_name');
    else if (key === 'database_id' && !isPlaceholder(rest)) add('database_id');
    else if (key === 'id' && inKv && !isPlaceholder(rest)) add('kv_id');

    if (kvDepth > 0) kvDepth += depthChange(raw);
    else if (key === 'kv_namespaces' && rest.startsWith('[')) {
      kvDepth = Math.max(depthChange(rest), 0);
      // `"kv_namespaces": [{ "id": "..." }]` on one line.
      if (kvDepth === 0 && /"id"\s*:/.test(rest)) {
        for (const m of rest.matchAll(/"id"\s*:\s*"([^"]*)"/g)) {
          if (m[1] !== PLACEHOLDER) add('kv_id');
        }
      }
    }
  });
  return out;
}

/** Violations in the given wrangler config files, read from disk. */
export function findCommittedIds(files: string[]): Violation[] {
  return files.flatMap((file) => scanText(file, readFileSync(file, 'utf8')));
}

export const REPO_ROOT: string = resolve(import.meta.dirname, '..');

/** Tracked packages/*\/wrangler.* files, as absolute paths. */
export function trackedWranglerFiles(cwd: string = REPO_ROOT): string[] {
  const out = execFileSync(
    'git',
    ['-C', cwd, 'ls-files', '-z', '--', 'packages/*/wrangler.*'],
    { encoding: 'utf8' },
  );
  return out
    .split('\0')
    .filter((p) => p !== '')
    .map((p) => resolve(cwd, p));
}

function main(): void {
  const violations = findCommittedIds(trackedWranglerFiles());
  if (violations.length === 0) {
    console.log('no committed Cloudflare ids');
    return;
  }
  for (const v of violations) {
    console.error(`${v.file}:${v.line}: ${v.reason} must not be committed`);
  }
  console.error(
    `Use ${PLACEHOLDER} for D1 and KV ids; drop account_id, routes and zone_name.`,
  );
  process.exit(1);
}

if (import.meta.main) main();
