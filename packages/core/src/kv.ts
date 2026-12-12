/** How long the redirect Worker keeps a link record in KV: 14 days. */
export const LINK_KV_TTL_SECONDS = 1209600;

/** Lowercase a hostname and strip one trailing dot. */
export function normalizeHostname(hostname: string): string {
  const lower = hostname.toLowerCase();
  return lower.endsWith('.') ? lower.slice(0, -1) : lower;
}

export function kvLinkKey(hostname: string, slug: string): string {
  return `link:${normalizeHostname(hostname)}:${slug}`;
}

export function kvDomainKey(hostname: string): string {
  return `domain:${normalizeHostname(hostname)}`;
}
