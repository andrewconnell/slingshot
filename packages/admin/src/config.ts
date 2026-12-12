import { isHostname } from '@andrewconnell/slingshot-core';

// Parsing and checking of the three per-instance settings. Messages
// name the setting and never include its value.
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

// `github:<id>` or `microsoft:<tid>/<oid>`, lowercase.
export type IdentityKey = string;

const HOSTNAME_SETTING = 'CLOUDFLARE_WORKER_ADMIN_HOSTNAME';
const ALLOW_LIST_SETTING = 'CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES';

const GUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const ENTRY = new RegExp(`^(?:github:[1-9][0-9]{0,19}|microsoft:${GUID}/${GUID})$`);

// The admin Worker's origin, from its configured hostname.
export function adminOrigin(env: Pick<Env, typeof HOSTNAME_SETTING>): string {
  const hostname = env.CLOUDFLARE_WORKER_ADMIN_HOSTNAME;
  if (!isHostname(hostname)) {
    throw new ConfigError(`${HOSTNAME_SETTING} is not a lowercase hostname`);
  }
  return `https://${hostname}`;
}

export function githubIdentityKey(id: number): IdentityKey {
  return `github:${id}`;
}

export function microsoftIdentityKey(tid: string, oid: string): IdentityKey {
  return `microsoft:${tid}/${oid}`.toLowerCase();
}

// An empty list is valid: nobody may sign in.
export function parseAllowList(raw: string): ReadonlySet<IdentityKey> {
  const entries = raw
    .split(/[\s,]+/)
    .filter((entry) => entry !== '')
    .map((entry) => entry.toLowerCase());
  entries.forEach((entry, index) => {
    if (!ENTRY.test(entry)) {
      throw new ConfigError(
        `${ALLOW_LIST_SETTING}: entry ${index + 1} is not github:<id> or microsoft:<tid>/<oid>`,
      );
    }
  });
  return new Set(entries);
}

// The one allow-list check. Callers never parse the list themselves.
export function isAllowed(
  env: Pick<Env, typeof ALLOW_LIST_SETTING>,
  key: IdentityKey,
): 'allowed' | 'denied' | 'misconfigured' {
  let list: ReadonlySet<IdentityKey>;
  try {
    list = parseAllowList(env.CLOUDFLARE_WORKER_ADMIN_ALLOWED_IDENTITIES);
  } catch {
    // any error fails closed: a ConfigError for a bad entry, or a
    // TypeError when the secret is unset
    console.error('allow-list invalid');
    return 'misconfigured';
  }
  return list.has(key.toLowerCase()) ? 'allowed' : 'denied';
}
