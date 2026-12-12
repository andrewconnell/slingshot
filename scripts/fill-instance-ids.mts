// Fills the D1 and KV ids into a wrangler.toml at deploy time. The
// committed files keep PLACEHOLDER_SET_BY_BOOTSTRAP because this repo
// is public (scripts/no-committed-ids.mts guards that); CI reads the
// real ids from GitHub secrets and rewrites the file in the runner's
// checkout just before `wrangler deploy`. The filled file is
// single-use in the CI checkout: never commit it or upload it as an
// artifact. KV ids are matched to their block's `binding`: LINKS gets
// CLOUDFLARE_KV_LINKS_NAMESPACE_ID, OAUTH_KV gets
// CLOUDFLARE_KV_OAUTH_NAMESPACE_ID (needed only for a file with an
// OAUTH_KV block). Under GitHub Actions the script masks every id in
// the log first, as defense in depth, because wrangler prints its
// bindings table there.
//
//   CLOUDFLARE_D1_DATABASE_ID=... CLOUDFLARE_KV_LINKS_NAMESPACE_ID=... \
//   CLOUDFLARE_KV_OAUTH_NAMESPACE_ID=... \
//     node scripts/fill-instance-ids.mts packages/admin/wrangler.toml
import { readFileSync, writeFileSync } from 'node:fs';

const PLACEHOLDER = 'PLACEHOLDER_SET_BY_BOOTSTRAP';
const DB_LINE = /^database_id = "PLACEHOLDER_SET_BY_BOOTSTRAP"$/gm;
const KV_PLACEHOLDER = `id = "${PLACEHOLDER}"`;
const BINDING_LINE = /^binding = "([^"]*)"$/m;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const KV_ID = /^[0-9a-f]{32}$/;

export interface InstanceIds {
  d1DatabaseId: string;
  kvLinksId: string;
  kvOauthId?: string;
}

function fillD1(toml: string, value: string): string {
  const count = toml.match(DB_LINE)?.length ?? 0;
  if (count !== 1) {
    throw new Error(
      `expected exactly one placeholder \`database_id\` line, found ${count}`,
    );
  }
  // a replacer function keeps `$` in the value literal
  return toml.replace(DB_LINE, () => `database_id = "${value}"`);
}

// Fills the placeholder `id` lines of one [[kv_namespaces]] block by
// its binding and counts the LINKS ones filled.
function fillKvBlock(
  block: string,
  ids: InstanceIds,
): { text: string; links: number } {
  const lines = block.split('\n');
  if (!lines.some((line) => line === KV_PLACEHOLDER)) {
    return { text: block, links: 0 };
  }
  const binding = BINDING_LINE.exec(block)?.[1];
  let id: string | undefined;
  if (binding === 'LINKS') {
    id = ids.kvLinksId;
  } else if (binding === 'OAUTH_KV') {
    id = ids.kvOauthId;
    if (id === undefined) {
      throw new Error(
        'the OAUTH_KV block needs CLOUDFLARE_KV_OAUTH_NAMESPACE_ID, which is unset',
      );
    }
  } else if (binding === undefined) {
    throw new Error('a [[kv_namespaces]] block has no `binding` line');
  } else {
    throw new Error(
      `no instance id is defined for the KV binding ${binding}`,
    );
  }
  const filled = lines.map((line) =>
    line === KV_PLACEHOLDER ? `id = "${id}"` : line,
  );
  return {
    text: filled.join('\n'),
    links: binding === 'LINKS' ? lines.filter((l) => l === KV_PLACEHOLDER).length : 0,
  };
}

// A KV block runs from a [[kv_namespaces]] line to the next line that
// starts with `[`, or to the end of the file.
function fillKv(toml: string, ids: InstanceIds): string {
  const lines = toml.split('\n');
  const out: string[] = [];
  let links = 0;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] as string;
    if (line === '[[kv_namespaces]]') {
      let end = i + 1;
      while (end < lines.length && !(lines[end] as string).startsWith('[')) end++;
      const filled = fillKvBlock(lines.slice(i, end).join('\n'), ids);
      links += filled.links;
      out.push(filled.text);
      i = end;
    } else {
      if (line === KV_PLACEHOLDER) {
        throw new Error('a placeholder `id` line sits outside any [[kv_namespaces]] block');
      }
      out.push(line);
      i++;
    }
  }
  if (links !== 1) {
    throw new Error(
      `expected exactly one placeholder id in the LINKS block (CLOUDFLARE_KV_LINKS_NAMESPACE_ID), found ${links}`,
    );
  }
  return out.join('\n');
}

export function fillInstanceIds(toml: string, ids: InstanceIds): string {
  if (!UUID.test(ids.d1DatabaseId)) {
    throw new Error(
      'CLOUDFLARE_D1_DATABASE_ID must be a lowercase UUID',
    );
  }
  if (!KV_ID.test(ids.kvLinksId)) {
    throw new Error(
      'CLOUDFLARE_KV_LINKS_NAMESPACE_ID must be 32 lowercase hex characters',
    );
  }
  if (ids.kvOauthId !== undefined && !KV_ID.test(ids.kvOauthId)) {
    throw new Error(
      'CLOUDFLARE_KV_OAUTH_NAMESPACE_ID must be 32 lowercase hex characters',
    );
  }
  let out = fillD1(toml, ids.d1DatabaseId);
  out = fillKv(out, ids);
  // quoted only: the header comment in wrangler.toml names the
  // placeholder too
  if (out.includes(`"${PLACEHOLDER}"`)) {
    throw new Error(`a ${PLACEHOLDER} placeholder remains after filling`);
  }
  return out;
}

function main(argv: string[], env: NodeJS.ProcessEnv): void {
  const file = argv[0];
  if (file === undefined) {
    throw new Error('usage: node scripts/fill-instance-ids.mts <wrangler.toml>');
  }
  const d1DatabaseId = env.CLOUDFLARE_D1_DATABASE_ID ?? '';
  const kvLinksId = env.CLOUDFLARE_KV_LINKS_NAMESPACE_ID ?? '';
  const kvOauthId = env.CLOUDFLARE_KV_OAUTH_NAMESPACE_ID ?? '';
  if (env.GITHUB_ACTIONS === 'true') {
    for (const value of [d1DatabaseId, kvLinksId, kvOauthId]) {
      if (value !== '') console.log(`::add-mask::${value}`);
    }
  }
  const out = fillInstanceIds(readFileSync(file, 'utf8'), {
    d1DatabaseId,
    kvLinksId,
    // unset or empty means no OAUTH_KV id
    kvOauthId: kvOauthId === '' ? undefined : kvOauthId,
  });
  writeFileSync(file, out);
}

if (import.meta.main) {
  try {
    main(process.argv.slice(2), process.env);
  } catch (err) {
    console.error(
      `fill-instance-ids: ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  }
}
