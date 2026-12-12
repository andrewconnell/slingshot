// The settings-names guard: workflow references vs .github/settings-names.json.
// Checks, numbered as in docs/ci-naming-conventions.md:
//   1 every reference is registered, as the right kind
//   2 every registry entry is referenced somewhere
//   3 every target name (legacy ?? name) follows R1-R4
//   4 every uppercase env key is the R5 mirror or listed in envKeys

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { conventionViolations, stripEnvSuffix, twinViolations } from './convention.mts';
import { scanRepo } from './scan.mts';
import type { Mapping, Ref, SettingKind } from './scan.mts';

export const REGISTRY_PATH = '.github/settings-names.json';
const KINDS: readonly string[] = ['var', 'secret'];
const id = (name: string, kind: string): string => `${name}/${kind}`;

/** One entry of .github/settings-names.json. */
export interface RegistryEntry {
  name: string;
  kind: SettingKind;
  legacy?: string;
  legacyKind?: SettingKind;
  legacyValue?: string;
  source?: string;
  optional?: boolean;
  envKeys?: string[];
}

export interface Registry {
  settings: RegistryEntry[];
}

export interface CheckInputs {
  registry: Registry;
  refs: Ref[];
  mappings: Mapping[];
}

export function targetName(entry: { name: string; legacy?: string }): string {
  return entry.legacy ?? entry.name;
}

function shapeErrors(input: unknown): string[] {
  const registry = input as Registry | null | undefined;
  if (!registry || !Array.isArray(registry.settings)) {
    return [`${REGISTRY_PATH}: expected an object with a "settings" array`];
  }
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const e of registry.settings) {
    if (typeof e.name !== 'string' || !KINDS.includes(e.kind)) {
      errors.push(`${REGISTRY_PATH}: ${JSON.stringify(e)} needs a string name and kind var|secret`);
      continue;
    }
    if (seen.has(id(e.name, e.kind))) errors.push(`${REGISTRY_PATH}: ${e.name} (${e.kind}) is listed twice`);
    seen.add(id(e.name, e.kind));
    if (e.kind === 'secret' && !e.source) errors.push(`${REGISTRY_PATH}: secret ${e.name} needs a "source"`);
    if (e.legacyKind !== undefined && !KINDS.includes(e.legacyKind)) {
      errors.push(`${REGISTRY_PATH}: ${e.name} legacyKind must be var|secret`);
    }
  }
  return errors;
}

export function checkSettings({ registry, refs, mappings }: CheckInputs): string[] {
  const shape = shapeErrors(registry);
  if (shape.length) return shape;
  const errors: string[] = [];
  const entries = registry.settings;
  const find = (name: string, kind: string): RegistryEntry | undefined => entries.find((e) => e.name === name && e.kind === kind);

  // 1
  const used = new Set<string>();
  for (const r of refs) {
    const entry = find(r.name, r.kind);
    const other = entries.find((e) => e.name === r.name);
    if (entry) used.add(id(entry.name, entry.kind));
    else if (other) errors.push(`${r.path}:${r.line}: ${r.name} is used as a ${r.kind} but registered as a ${other.kind}`);
    else errors.push(`${r.path}:${r.line}: ${r.kind === 'var' ? 'vars' : 'secrets'}.${r.name} is not in ${REGISTRY_PATH}`);
  }

  // 2
  for (const e of entries) {
    if (!used.has(id(e.name, e.kind))) errors.push(`${REGISTRY_PATH}: ${e.name} (${e.kind}) is referenced nowhere in .github/`);
  }

  // 3
  const targets = new Map<string, number>();
  for (const e of entries) {
    const t = id(targetName(e), e.legacyKind ?? e.kind);
    targets.set(t, (targets.get(t) ?? 0) + 1);
  }
  for (const [t, n] of targets) {
    if (n > 1) {
      const [name, kind] = t.split('/') as [string, string];
      errors.push(`${REGISTRY_PATH}: ${name} (${kind}) is the target of more than one entry`);
    }
  }
  const targetNames = [...new Set(entries.map(targetName))];
  for (const t of targetNames) for (const v of conventionViolations(t)) errors.push(`${t}: ${v}`);
  errors.push(...twinViolations(targetNames));

  // 4
  for (const m of mappings) {
    const entry = find(m.name, m.kind);
    if (!entry) continue;
    const mirror = stripEnvSuffix(entry.name);
    const allowed = new Set([entry.name, mirror, ...(entry.envKeys ?? [])]);
    if (!allowed.has(m.key)) {
      errors.push(`${m.path}:${m.line}: ${m.key} carries ${m.name}; R5 expects ${mirror}, or list ${m.key} in its envKeys`);
    }
  }

  return [...new Set(errors)];
}

export function loadRepoInputs(root: string): CheckInputs {
  const registry = JSON.parse(readFileSync(join(root, REGISTRY_PATH), 'utf8')) as Registry;
  const { refs, mappings } = scanRepo(root);
  return { registry, refs, mappings };
}
