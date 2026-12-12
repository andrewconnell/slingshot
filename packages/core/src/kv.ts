export function kvLinkKey(hostname: string, slug: string): string {
  return `link:${hostname.toLowerCase()}:${slug}`;
}

export function kvDomainKey(hostname: string): string {
  return `domain:${hostname.toLowerCase()}`;
}
