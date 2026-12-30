// Naming convention for GitHub Actions repo variables and secrets.
// docs/ci-naming-conventions.md is the prose; this module is the
// executable form. Change both together.

export const PREFIXES = ['CLOUDFLARE', 'CI', 'OAUTH', 'NPM', 'AHREFS', 'AZURE', 'GOOGLE', 'MICROSOFT'];
const ENV_WORDS = ['PRODUCTION', 'PREVIEW'];
const BANNED = ['CF', 'SLINGSHOT'];
const ID_WORDS_ALLOWED = ['UUID', 'GUID'];

/** The env key a setting mirrors under R5: its name minus the environment word. */
export function stripEnvSuffix(name: string): string {
  return name.replace(/_(PRODUCTION|PREVIEW)$/, '');
}

/** R1-R4 violations for one name; empty when it conforms. */
export function conventionViolations(name: string): string[] {
  if (!/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/.test(name)) {
    return ['R1 shape: uppercase words joined by single underscores, two words or more'];
  }
  const words = name.split('_');
  const v: string[] = [];
  if (!PREFIXES.includes(words[0] as string)) {
    v.push(`R2/R3 prefix: '${words[0]}' is not one of ${PREFIXES.join(', ')}`);
  }
  for (const w of words) {
    if (BANNED.includes(w)) v.push(`R2 banned word '${w}'`);
    if (w === 'LIVE') v.push("R4 banned word 'LIVE': use PRODUCTION");
    if (/^[A-Z0-9]{2,}ID$/.test(w) && !ID_WORDS_ALLOWED.includes(w)) {
      v.push(`R1 run-together '${w}': write '${w.slice(0, -2)}_ID'`);
    }
  }
  words.forEach((w: string, i: number) => {
    if (ENV_WORDS.includes(w) && i !== words.length - 1) v.push(`R4 '${w}' must be the last word`);
  });
  if (words[0] === 'OAUTH' && !/^OAUTH_[A-Z0-9]+_(?:CLIENT_ID|CLIENT_SECRET)$/.test(name)) {
    v.push('R3 OAuth names are OAUTH_<PROVIDER>_CLIENT_ID or OAUTH_<PROVIDER>_CLIENT_SECRET');
  }
  return v;
}

/** R4: every _PRODUCTION name needs a _PREVIEW twin, and the reverse. */
export function twinViolations(names: string[]): string[] {
  const all = new Set(names);
  const v: string[] = [];
  for (const name of names) {
    const m = name.match(/^(.+)_(PRODUCTION|PREVIEW)$/);
    if (!m) continue;
    const twin = `${m[1]}_${m[2] === 'PRODUCTION' ? 'PREVIEW' : 'PRODUCTION'}`;
    if (!all.has(twin)) v.push(`R4 ${name} has no twin ${twin}`);
  }
  return v;
}
