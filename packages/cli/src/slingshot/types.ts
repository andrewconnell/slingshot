export interface ApiUtm {
  source: string | null;
  medium: string | null;
  campaign: string | null;
  term: string | null;
  content: string | null;
}

/** The fields of the admin API's `Link` that the CLI reads. */
export interface ApiLink {
  id: string;
  domain: string;
  slug: string;
  destination: string;
  title: string | null;
  status: number;
  tags: string[];
  utm: ApiUtm;
  expiresAt: string | null;
  expiredDestination: string | null;
  source: string;
  shortioId: string | null;
  createdAt: string;
  updatedAt: string;
}

const UNEXPECTED = 'The API sent a link in an unexpected shape.';

type Obj = Record<string, unknown>;

function isObj(x: unknown): x is Obj {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

function str(o: Obj, key: string): string {
  const v = o[key];
  if (typeof v !== 'string') throw new Error(UNEXPECTED);
  return v;
}

function strOrNull(o: Obj, key: string): string | null {
  const v = o[key];
  if (v === null) return null;
  if (typeof v !== 'string') throw new Error(UNEXPECTED);
  return v;
}

function parseUtm(x: unknown): ApiUtm {
  if (!isObj(x)) throw new Error(UNEXPECTED);
  return {
    source: strOrNull(x, 'source'),
    medium: strOrNull(x, 'medium'),
    campaign: strOrNull(x, 'campaign'),
    term: strOrNull(x, 'term'),
    content: strOrNull(x, 'content'),
  };
}

/**
 * Checks the fields `ApiLink` declares and ignores the rest (the API
 * also sends `shortUrl`, `og`, `health` and more).
 */
export function parseApiLink(x: unknown): ApiLink {
  if (!isObj(x)) throw new Error(UNEXPECTED);
  const { status, tags } = x;
  if (typeof status !== 'number') throw new Error(UNEXPECTED);
  if (!Array.isArray(tags) || !tags.every((t) => typeof t === 'string')) {
    throw new Error(UNEXPECTED);
  }
  return {
    id: str(x, 'id'),
    domain: str(x, 'domain'),
    slug: str(x, 'slug'),
    destination: str(x, 'destination'),
    title: strOrNull(x, 'title'),
    status,
    tags: tags as string[],
    utm: parseUtm(x.utm),
    expiresAt: strOrNull(x, 'expiresAt'),
    expiredDestination: strOrNull(x, 'expiredDestination'),
    source: str(x, 'source'),
    shortioId: strOrNull(x, 'shortioId'),
    createdAt: str(x, 'createdAt'),
    updatedAt: str(x, 'updatedAt'),
  };
}
