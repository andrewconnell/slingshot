// Fills the D1 and KV ids into a wrangler.toml at deploy time. The
// committed files keep PLACEHOLDER_SET_BY_BOOTSTRAP because this repo
// is public (scripts/no-committed-ids.mts guards that); CI reads the
// real ids from GitHub variables and rewrites the file in the runner's
// checkout just before `wrangler deploy`. The filled file is
// single-use in the CI checkout: never commit it or upload it as an
// artifact. Under GitHub Actions the script masks both ids in the log
// first, because wrangler prints its bindings table there and GitHub
// masks secrets but not variables.
//
// Limit: the KV line match ignores the binding name, so a file may hold
// one KV namespace today. Issue #3 extends this per binding.
//
//   CLOUDFLARE_D1_DATABASE_ID=... CLOUDFLARE_KV_LINKS_NAMESPACE_ID=... \
//     node scripts/fill-instance-ids.mts packages/redirect/wrangler.toml
import { readFileSync, writeFileSync } from 'node:fs';

const PLACEHOLDER = 'PLACEHOLDER_SET_BY_BOOTSTRAP';
const DB_LINE = /^database_id = "PLACEHOLDER_SET_BY_BOOTSTRAP"$/gm;
const KV_LINE = /^id = "PLACEHOLDER_SET_BY_BOOTSTRAP"$/gm;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const KV_ID = /^[0-9a-f]{32}$/;

export interface InstanceIds {
  d1DatabaseId: string;
  kvLinksId: string;
}

function replaceOnce(
  toml: string,
  line: RegExp,
  key: string,
  value: string,
): string {
  const count = toml.match(line)?.length ?? 0;
  if (count !== 1) {
    throw new Error(
      `expected exactly one placeholder \`${key}\` line, found ${count}`,
    );
  }
  // a replacer function keeps `$` in the value literal
  return toml.replace(line, () => `${key} = "${value}"`);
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
  let out = replaceOnce(toml, DB_LINE, 'database_id', ids.d1DatabaseId);
  out = replaceOnce(out, KV_LINE, 'id', ids.kvLinksId);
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
  if (env.GITHUB_ACTIONS === 'true') {
    for (const value of [d1DatabaseId, kvLinksId]) {
      if (value !== '') console.log(`::add-mask::${value}`);
    }
  }
  const out = fillInstanceIds(readFileSync(file, 'utf8'), {
    d1DatabaseId,
    kvLinksId,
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
