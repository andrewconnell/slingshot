// Fills the instance vars into a wrangler.toml at deploy time. The
// committed files declare each var under `[vars]` as an empty string
// because this repo is public; CI sets an environment variable of the
// same name from a GitHub secret, and this script rewrites the file in
// the runner's checkout just before the deploy. The filled file is
// single-use in the CI checkout: never commit it or upload it as an
// artifact. A var whose environment variable is unset or empty stays
// empty. Only names are printed, never values.
//
// Under GitHub Actions the script masks every value first, as defense
// in depth, because the deploy prints the Worker's vars in the public
// log. Wrangler versions that print them cut a value of 40 or more
// characters to 37 plus "...", which exact-value masking cannot hide,
// so that prefix is masked too.
//
//   CLOUDFLARE_WORKER_ADMIN_HOSTNAME=... \
//     node scripts/fill-worker-vars.mts packages/redirect/wrangler.toml
import { readFileSync, writeFileSync } from 'node:fs';

const HEADER = '[vars]';
const EMPTY_VAR = /^([A-Z][A-Z0-9_]*) = ""$/;
// printable ASCII without `"` and `\`: nothing to escape in TOML, and
// no line break that could start a second workflow command
const SAFE_VALUE = /^[ !#-[\]-~]+$/;
const TRUNCATED_FROM = 40;
const TRUNCATED_TO = 37;

export interface FilledVars {
  toml: string;
  /** Names of the vars that got a value, in file order. */
  filled: string[];
  /** Names of the vars left empty, in file order. */
  empty: string[];
}

export function fillWorkerVars(
  toml: string,
  env: Record<string, string | undefined>,
): FilledVars {
  const lines = toml.split('\n');
  const headers = lines.flatMap((line, i) => (line === HEADER ? [i] : []));
  if (headers.length !== 1) {
    throw new Error(`expected exactly one ${HEADER} table, found ${headers.length}`);
  }
  const filled: string[] = [];
  const empty: string[] = [];
  // the table runs to the next line that starts with `[`
  for (let i = (headers[0] as number) + 1; i < lines.length; i++) {
    const line = lines[i] as string;
    if (line.startsWith('[')) break;
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue;
    const name = EMPTY_VAR.exec(line)?.[1];
    // never print the line: it may already hold a value
    if (name === undefined) {
      throw new Error(`line ${i + 1}: expected NAME = "" under ${HEADER}`);
    }
    const value = env[name] ?? '';
    if (value === '') {
      empty.push(name);
      continue;
    }
    if (!SAFE_VALUE.test(value)) {
      throw new Error(`${name} must be printable ASCII without quotes or backslashes`);
    }
    lines[i] = `${name} = "${value}"`;
    filled.push(name);
  }
  if (filled.length + empty.length === 0) {
    throw new Error(`${HEADER} declares no vars`);
  }
  return { toml: lines.join('\n'), filled, empty };
}

/** The strings to mask for a value that the deploy may print. */
export function masksFor(value: string): string[] {
  return value.length >= TRUNCATED_FROM
    ? [value, value.slice(0, TRUNCATED_TO)]
    : [value];
}

function main(argv: string[], env: NodeJS.ProcessEnv): void {
  const file = argv[0];
  if (file === undefined) {
    throw new Error('usage: node scripts/fill-worker-vars.mts <wrangler.toml>');
  }
  // fillWorkerVars validates every value before anything is printed, so
  // a workflow command is only ever built from a valid one
  const { toml, filled, empty } = fillWorkerVars(readFileSync(file, 'utf8'), env);
  if (env.GITHUB_ACTIONS === 'true') {
    for (const name of filled) {
      for (const mask of masksFor(env[name] as string)) {
        // the runner decodes %XX in a workflow command
        console.log(`::add-mask::${mask.replaceAll('%', '%25')}`);
      }
    }
  }
  writeFileSync(file, toml);
  console.log(`fill-worker-vars: set ${filled.join(', ') || 'none'}`);
  console.log(`fill-worker-vars: left empty ${empty.join(', ') || 'none'}`);
}

if (import.meta.main) {
  try {
    main(process.argv.slice(2), process.env);
  } catch (err) {
    console.error(
      `fill-worker-vars: ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  }
}
