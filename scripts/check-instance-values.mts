// Checks the instance values of one Worker before `cf build` reads them
// from the environment (scripts/instance-values.mts). It fails when a
// required value is missing or any value is malformed, and masks each
// value in the log, because the deploy prints the Worker's bindings in
// public. It prints names, never values.
//
//   CLOUDFLARE_D1_DATABASE_ID=... CLOUDFLARE_KV_LINKS_NAMESPACE_ID=... \
//     node scripts/check-instance-values.mts redirect
import { readValue, WORKERS, type Env } from './instance-values.mts';

/**
 * The strings to mask for a value. The deploy cuts a printed var of 40
 * or more characters to 37 plus "...", which exact-value masking cannot
 * hide, so that prefix is masked too.
 */
export function masksFor(value: string): string[] {
  return value.length >= 40 ? [value, value.slice(0, 37)] : [value];
}

export interface CheckedValues {
  /** Names of the values that are set. */
  set: string[];
  /** Names of the optional values that are unset. */
  unset: string[];
}

/** Throws, naming every problem, unless a Worker's values can deploy. */
export function checkWorker(worker: string, env: Env): CheckedValues {
  const values = Object.hasOwn(WORKERS, worker) ? WORKERS[worker] : undefined;
  if (values === undefined) {
    throw new Error(`usage: node scripts/check-instance-values.mts <${Object.keys(WORKERS).join('|')}>`);
  }
  const problems: string[] = [];
  const set: string[] = [];
  const unset: string[] = [];
  for (const name of [...values.required, ...values.optional]) {
    try {
      if (readValue(name, env) !== undefined) set.push(name);
      else if (values.required.includes(name)) problems.push(`${name} is not set`);
      else unset.push(name);
    } catch (err) {
      problems.push(err instanceof Error ? err.message : String(err));
    }
  }
  if (problems.length > 0) throw new Error(problems.join('; '));
  return { set, unset };
}

function main(argv: string[], env: Env): void {
  // checked before anything is printed, so a workflow command is only
  // ever built from a valid value
  const { set, unset } = checkWorker(argv[0] ?? '', env);
  if (env.GITHUB_ACTIONS === 'true') {
    for (const name of set) {
      for (const mask of masksFor(env[name] as string)) {
        // the runner decodes %XX in a workflow command
        console.log(`::add-mask::${mask.replaceAll('%', '%25')}`);
      }
    }
  }
  console.log(`check-instance-values: set ${set.join(', ')}`);
  console.log(`check-instance-values: not set ${unset.join(', ') || 'none'}`);
}

if (import.meta.main) {
  try {
    main(process.argv.slice(2), process.env);
  } catch (err) {
    console.error(
      `check-instance-values: ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  }
}
