import { parsePath } from '@andrewconnell/slingshot-core/path';
import { isValidSlug } from '@andrewconnell/slingshot-core/slug';
import type {
  DomainFeature,
  LinkFeature,
  ShortioDomain,
  ShortioLink,
} from '../shortio/types.ts';

export type SlugFinding =
  | 'multi-segment'
  | 'trailing-slash'
  | 'plus'
  | 'leading-dot'
  | 'non-ascii'
  | 'whitespace-or-control'
  | 'percent-encoded'
  | 'invalid-slug'
  | 'misrouted';

function describeRoute(pathname: string, slug: string): string | null {
  const parsed = parsePath(pathname);
  switch (parsed.kind) {
    case 'link':
      return parsed.slug === slug ? null : `link "${parsed.slug}"`;
    case 'preview':
      return `preview of "${parsed.slug}"`;
    case 'qr':
      return `qr of "${parsed.slug}"`;
    case 'root':
      return 'root';
    case 'well-known':
      return 'well-known';
    case 'invalid':
      return 'invalid';
  }
}

/**
 * What the routing rules would make of a short.io slug: which of its
 * characters are risky, and where a request for it would really go.
 */
export function analyzeSlug(slug: string): {
  findings: SlugFinding[];
  routesAs: string | null;
} {
  const checks: [SlugFinding, boolean][] = [
    ['multi-segment', slug.replace(/\/+$/, '').includes('/')],
    ['trailing-slash', slug.endsWith('/')],
    ['plus', slug.includes('+')],
    ['leading-dot', slug.startsWith('.')],
    ['non-ascii', /[^\u0000-\u007e]/.test(slug)],
    // eslint-disable-next-line no-control-regex
    ['whitespace-or-control', /[\s\u0000-\u001f\u007f]/.test(slug)],
    ['percent-encoded', /%[0-9A-Fa-f]{2}/.test(slug)],
    ['invalid-slug', !isValidSlug(slug)],
  ];
  const findings = checks.filter(([, on]) => on).map(([name]) => name);
  let routesAs: string | null;
  try {
    routesAs = describeRoute(new URL(`https://h/${slug}`).pathname, slug);
  } catch {
    /* v8 ignore next -- @preserve no string after "https://h/" makes new URL throw */
    routesAs = 'invalid';
  }
  if (routesAs !== null) findings.push('misrouted');
  return { findings, routesAs };
}

/** Pairs `x` and `x/` that both exist; short.io keeps them apart. */
export function trailingSlashTwins(slugs: string[]): [string, string][] {
  const all = new Set(slugs);
  return slugs
    .filter((slug) => !slug.endsWith('/') && all.has(`${slug}/`))
    .map((slug): [string, string] => [slug, `${slug}/`]);
}

export interface InventoryFinding {
  idString: string;
  slug: string | null;
  slugFindings: SlugFinding[];
  routesAs: string | null;
  features: LinkFeature[];
}

export interface InventoryReport {
  version: 1;
  generatedAt: string;
  /** Domains short.io listed that the parser refused. */
  unparsedDomains: { shortioId: number | null; hostname: string | null }[];
  domains: {
    hostname: string;
    shortioId: number;
    links: number;
    unparsed: number;
    domainFeatures: DomainFeature[];
    trailingSlashTwins: [string, string][];
    findings: InventoryFinding[];
  }[];
  totals: { domains: number; links: number; linksWithFindings: number };
}

export interface InventoryInput {
  domain: ShortioDomain;
  links: ShortioLink[];
  unparsed: number;
  targeting: Map<string, { countries: unknown[]; regions: unknown[] }>;
}

function findingFor(
  link: ShortioLink,
  targeting: InventoryInput['targeting'],
): InventoryFinding | null {
  const features = [...link.features];
  const geo = targeting.get(link.idString);
  if (geo !== undefined && geo.countries.length > 0) features.push('geo-country');
  if (geo !== undefined && geo.regions.length > 0) features.push('geo-region');
  const slug =
    link.slug === null
      ? { findings: ['invalid-slug' as const], routesAs: null }
      : analyzeSlug(link.slug);
  if (slug.findings.length === 0 && features.length === 0) return null;
  return {
    idString: link.idString,
    slug: link.slug,
    slugFindings: slug.findings,
    routesAs: slug.routesAs,
    features,
  };
}

export function buildInventory(
  input: InventoryInput[],
  now: Date,
  unparsedDomains: InventoryReport['unparsedDomains'] = [],
): InventoryReport {
  const domains = input.map(({ domain, links, unparsed, targeting }) => ({
    hostname: domain.hostname,
    shortioId: domain.id,
    links: links.length,
    unparsed,
    domainFeatures: domain.features,
    trailingSlashTwins: trailingSlashTwins(
      links.flatMap((link) => link.slug ?? []),
    ),
    findings: links.flatMap((link) => findingFor(link, targeting) ?? []),
  }));
  return {
    version: 1,
    generatedAt: now.toISOString(),
    unparsedDomains,
    domains,
    totals: {
      domains: domains.length,
      links: domains.reduce((sum, d) => sum + d.links, 0),
      linksWithFindings: domains.reduce((sum, d) => sum + d.findings.length, 0),
    },
  };
}
