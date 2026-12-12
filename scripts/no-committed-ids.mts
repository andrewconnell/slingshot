// The no-committed-ids guard. This repo is public, so no Cloudflare
// instance value may sit in a tracked packages/*/wrangler.* file: no
// account_id, no routes, no zone_name, and D1 and KV ids (preview ids
// too) stay PLACEHOLDER_SET_BY_BOOTSTRAP. CI fills them in at deploy
// time with scripts/fill-instance-ids.mts.
// scripts/no-committed-ids.test.mts runs the guard under
// `npm run test:scripts`; `node scripts/no-committed-ids.mts` runs it
// alone.
//
// Line scanner on purpose: no TOML parser dependency. It reads TOML
// (wrangler.toml) and JSONC (wrangler.jsonc, wrangler.json) keys.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';

export type ViolationReason =
  | 'account_id'
  | 'routes'
  | 'zone_name'
  | 'zone_id'
  | 'database_id'
  | 'kv_id';

export interface Violation {
  file: string;
  /** 1-based. */
  line: number;
  reason: ViolationReason;
}

export const PLACEHOLDER = 'PLACEHOLDER_SET_BY_BOOTSTRAP';

// A TOML table header, with an optional trailing comment. Dotted names
// cover env-scoped tables such as [[env.production.kv_namespaces]].
const TABLE =
  /^\s*\[\[?\s*([A-Za-z0-9_."-]+)\s*\]\]?\s*(?:#.*)?$/;
// A watched key anywhere on a line (TOML `key =`, JSON `"key":`, and
// keys inside inline tables or minified JSON), with its value token.
// `\b` does not split `preview_id` (`_` is a word character), so the
// preview_ prefix is spelled out for the D1 and KV id keys.
const KEY =
  /"?\b(account_id|(?:preview_)?database_id|zone_name|zone_id|routes|route|(?:preview_)?id)\b"?\s*[=:]\s*("[^"]*"|[^,}\s]*)/g;
// Start of an inline kv_namespaces array: `kv_namespaces = [` or
// `"kv_namespaces": [`.
const KV_ARRAY = /"?\bkv_namespaces\b"?\s*[=:]\s*\[/;

function isPlaceholder(value: string): boolean {
  return value === `"${PLACEHOLDER}"`;
}

/**
 * Walks `text` from `from` at bracket `depth` and returns where the
 * kv_namespaces array ends on this line (`end`, text.length if it
 * stays open) and the depth left at the end of the line.
 */
function walkBrackets(
  text: string,
  from: number,
  depth: number,
): { end: number; depth: number } {
  for (let i = from; i < text.length; i++) {
    if (text[i] === '[') depth++;
    else if (text[i] === ']' && --depth === 0) return { end: i, depth };
  }
  return { end: text.length, depth };
}

/**
 * Blanks out JSONC block comments and `//` line comments so their
 * text is never scanned. Only for .json and .jsonc files: TOML has
 * `#` comments and single-quoted strings, where `/*` means nothing.
 * `open` carries whether a comment is still open from a previous
 * line. Text inside a double-quoted string is left alone, so a route
 * pattern such as "example.com/*" does not start a comment.
 */
function stripBlockComments(
  raw: string,
  open: boolean,
): { text: string; open: boolean } {
  let text = '';
  let inString = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i] as string;
    if (open) {
      if (c === '*' && raw[i + 1] === '/') {
        open = false;
        i++;
      }
    } else if (inString) {
      text += c;
      if (c === '\\') text += raw[++i] ?? '';
      else if (c === '"') inString = false;
    } else if (c === '/' && raw[i + 1] === '*') {
      open = true;
      i++;
    } else if (c === '/' && raw[i + 1] === '/') {
      break;
    } else {
      if (c === '"') inString = true;
      text += c;
    }
  }
  return { text, open };
}

export function scanText(file: string, text: string): Violation[] {
  const out: Violation[] = [];
  // TOML: dotted segments of the current [table] or [[table]] header.
  let segments: string[] = [];
  // Bracket depth inside a kv_namespaces array value, 0 outside.
  let kvDepth = 0;
  let inBlockComment = false;
  const isJson = /\.jsonc?$/.test(file);
  text.split('\n').forEach((original, i) => {
    const line = i + 1;
    let raw = original;
    if (isJson) {
      const stripped = stripBlockComments(original, inBlockComment);
      inBlockComment = stripped.open;
      raw = stripped.text;
    }
    const trimmed = raw.trim();
    if (trimmed.startsWith('#') || trimmed.startsWith('//')) return;
    const add = (reason: ViolationReason) => out.push({ file, line, reason });

    const t = raw.match(TABLE);
    if (t) {
      segments = (t[1] as string).replaceAll('"', '').split('.');
      if (segments.includes('routes')) add('routes');
      return;
    }

    const inKvTable = segments.includes('kv_namespaces');
    // Span of this line that is inside a kv_namespaces array value.
    let kvFrom = -1;
    let kvTo = -1;
    if (kvDepth > 0) {
      const w = walkBrackets(raw, 0, kvDepth);
      [kvFrom, kvTo, kvDepth] = [0, w.end, w.depth];
    } else {
      const start = raw.match(KV_ARRAY);
      if (start) {
        kvFrom = (start.index as number) + start[0].length;
        const w = walkBrackets(raw, kvFrom, 1);
        [kvTo, kvDepth] = [w.end, w.depth];
      }
    }

    for (const m of raw.matchAll(KEY)) {
      // preview_id and preview_database_id get the same rule as the
      // production id.
      const key = (m[1] as string).replace(/^preview_/, '');
      const value = m[2] as string;
      const at = m.index as number;
      const inKv = inKvTable || (kvFrom >= 0 && at >= kvFrom && at < kvTo);
      if (key === 'account_id') add('account_id');
      else if (key === 'routes' || key === 'route') add('routes');
      else if (key === 'zone_name') add('zone_name');
      else if (key === 'zone_id') add('zone_id');
      else if (key === 'database_id' && !isPlaceholder(value)) {
        add('database_id');
      } else if (key === 'id' && inKv && !isPlaceholder(value)) add('kv_id');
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

/** One report line, with the file path relative to the repo root. */
export function formatViolation(v: Violation): string {
  return `${relative(REPO_ROOT, v.file)}:${v.line}: ${v.reason} must not be committed`;
}

function main(): void {
  const violations = findCommittedIds(trackedWranglerFiles());
  if (violations.length === 0) {
    console.log('no committed Cloudflare ids');
    return;
  }
  for (const v of violations) {
    console.error(formatViolation(v));
  }
  console.error(
    `Use ${PLACEHOLDER} for D1 and KV ids; drop account_id, routes, zone_name and zone_id.`,
  );
  process.exit(1);
}

if (import.meta.main) main();
