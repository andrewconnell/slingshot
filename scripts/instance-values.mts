// The Worker instance values: which environment variables each Worker's
// cloudflare.config.ts reads, and what a valid value looks like. This
// repo is public, so the config files hold no value: they call the
// functions here, which read the environment at build time. The deploy
// workflows set the variables from GitHub secrets, and everywhere else
// (tests, type generation, a local build) they are unset, so ids fall
// back to PLACEHOLDER_SET_BY_BOOTSTRAP and vars to an empty string.
//
// The deploy workflows run scripts/check-instance-values.mts before
// `cf build`, so a missing value fails the deploy instead.
export const PLACEHOLDER = 'PLACEHOLDER_SET_BY_BOOTSTRAP';

export type Env = Record<string, string | undefined>;

interface Rule {
  readonly pattern: RegExp;
  readonly expected: string;
}

const D1_ID: Rule = {
  pattern: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
  expected: 'a lowercase UUID',
};
const KV_ID: Rule = {
  pattern: /^[0-9a-f]{32}$/,
  expected: '32 lowercase hex characters',
};
// printable ASCII, so no line break can start a second workflow command
const VAR: Rule = {
  pattern: /^[ -~]+$/,
  expected: 'printable ASCII',
};
const LOGS_DESTINATION: Rule = {
  pattern: /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/,
  expected:
    "1 to 64 letters, digits, '-' or '_', starting with a letter or digit",
};

const RULES: Readonly<Record<string, Rule>> = {
  CLOUDFLARE_D1_DATABASE_ID: D1_ID,
  CLOUDFLARE_KV_LINKS_NAMESPACE_ID: KV_ID,
  CLOUDFLARE_KV_OAUTH_NAMESPACE_ID: KV_ID,
  CLOUDFLARE_OBSERVABILITY_LOGS_DESTINATION: LOGS_DESTINATION,
  CLOUDFLARE_ACCOUNT_ID: VAR,
  CLOUDFLARE_WORKER_ADMIN_HOSTNAME: VAR,
  CLOUDFLARE_WORKER_REDIRECT_VERIFY_HOSTNAME: VAR,
  OAUTH_GITHUB_CLIENT_ID: VAR,
  OAUTH_MICROSOFT_CLIENT_ID: VAR,
};

interface WorkerValues {
  readonly required: readonly string[];
  readonly optional: readonly string[];
}

/** The instance values each Worker's cloudflare.config.ts reads. */
export const WORKERS: Readonly<Record<string, WorkerValues>> = {
  admin: {
    required: [
      'CLOUDFLARE_D1_DATABASE_ID',
      'CLOUDFLARE_KV_LINKS_NAMESPACE_ID',
      'CLOUDFLARE_KV_OAUTH_NAMESPACE_ID',
      'CLOUDFLARE_ACCOUNT_ID',
      'CLOUDFLARE_WORKER_ADMIN_HOSTNAME',
    ],
    // the workflow's settings check requires one complete provider
    optional: [
      'OAUTH_GITHUB_CLIENT_ID',
      'OAUTH_MICROSOFT_CLIENT_ID',
      'CLOUDFLARE_OBSERVABILITY_LOGS_DESTINATION',
    ],
  },
  redirect: {
    required: ['CLOUDFLARE_D1_DATABASE_ID', 'CLOUDFLARE_KV_LINKS_NAMESPACE_ID'],
    optional: [
      'CLOUDFLARE_WORKER_ADMIN_HOSTNAME',
      'CLOUDFLARE_WORKER_REDIRECT_VERIFY_HOSTNAME',
      'CLOUDFLARE_OBSERVABILITY_LOGS_DESTINATION',
    ],
  },
};

// The Worker packages type-check their config with Workers types, which
// declare no `process`.
function processEnv(): Env {
  return (globalThis as { process?: { env: Env } }).process?.env ?? {};
}

/** A valid value, or undefined when it is unset or empty. */
export function readValue(name: string, env: Env): string | undefined {
  const rule = RULES[name];
  if (rule === undefined) throw new Error(`${name} is not an instance value`);
  const value = env[name] ?? '';
  if (value === '') return undefined;
  if (!rule.pattern.test(value)) {
    throw new Error(`${name} must be ${rule.expected}`);
  }
  return value;
}

/** A D1 or KV id; the placeholder when it is unset. */
export function instanceId(name: string, env: Env = processEnv()): string {
  return readValue(name, env) ?? PLACEHOLDER;
}

/** A plain-text Worker var; empty when it is unset. */
export function instanceVar(name: string, env: Env = processEnv()): string {
  return readValue(name, env) ?? '';
}

/**
 * The OpenTelemetry logs destination as the `destinations` key of
 * `observability.logs`; no key when it is unset, so export stays off.
 */
export function logsDestinations(env: Env = processEnv()): {
  destinations?: string[];
} {
  const name = readValue('CLOUDFLARE_OBSERVABILITY_LOGS_DESTINATION', env);
  return name === undefined ? {} : { destinations: [name] };
}
