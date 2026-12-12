// Finds every repo variable/secret reference in .github/.
// Line-based on purpose: a reference can sit in `if:`, `env:`, `with:`
// or inside a run script, and only the raw text sees all of them.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export type SettingKind = 'var' | 'secret';

/** A `vars.X` / `secrets.X` reference. */
export interface Ref {
  name: string;
  kind: SettingKind;
  path: string;
  line: number;
}

/** An uppercase env key assigned one setting. */
export interface Mapping extends Ref {
  key: string;
}

export interface ScanResult {
  refs: Ref[];
  mappings: Mapping[];
}

// The lookbehind skips file names like admin-secrets.json and $X/secrets.y.
const REF = /(?<![\w.\-/$])(vars|secrets)\.([A-Za-z0-9_]+)\b/g;
// An uppercase env key assigned exactly one setting, optionally with a
// `|| 'default'` fallback and a trailing comment. Lowercase keys are
// action inputs (`with:`), which R5 does not govern.
const MAPPING = /^\s*(?:-\s+)?([A-Z][A-Z0-9_]*):\s*\$\{\{\s*(vars|secrets)\.([A-Za-z0-9_]+)\s*(?:\|\|[^}]*)?\}\}\s*(?:#.*)?$/;
const KIND: Record<string, SettingKind> = { vars: 'var', secrets: 'secret' };
const IGNORED = new Set(['GITHUB_TOKEN']);

export function scanText(path: string, text: string): ScanResult {
  const refs: Ref[] = [];
  const mappings: Mapping[] = [];
  text.split('\n').forEach((raw, i) => {
    const line = i + 1;
    if (raw.trimStart().startsWith('#')) return;
    for (const m of raw.matchAll(REF)) {
      if (!IGNORED.has(m[2] as string)) refs.push({ name: m[2] as string, kind: KIND[m[1] as string] as SettingKind, path, line });
    }
    const mm = raw.match(MAPPING);
    if (mm && !IGNORED.has(mm[3] as string)) {
      mappings.push({ key: mm[1] as string, name: mm[3] as string, kind: KIND[mm[2] as string] as SettingKind, path, line });
    }
  });
  return { refs, mappings };
}

export function workflowFiles(root: string): string[] {
  // Either directory may not exist yet in a young repo.
  const workflows = join(root, '.github', 'workflows');
  const files = existsSync(workflows)
    ? readdirSync(workflows)
        .filter((f) => /\.ya?ml$/.test(f))
        .map((f) => join('.github', 'workflows', f))
    : [];
  const actions = join(root, '.github', 'actions');
  if (!existsSync(actions)) return files.sort();
  for (const d of readdirSync(actions, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    for (const f of ['action.yml', 'action.yaml']) {
      if (existsSync(join(actions, d.name, f))) files.push(join('.github', 'actions', d.name, f));
    }
  }
  return files.sort();
}

export function scanRepo(root: string): ScanResult {
  const refs: Ref[] = [];
  const mappings: Mapping[] = [];
  for (const rel of workflowFiles(root)) {
    const r = scanText(rel, readFileSync(join(root, rel), 'utf8'));
    refs.push(...r.refs);
    mappings.push(...r.mappings);
  }
  return { refs, mappings };
}
