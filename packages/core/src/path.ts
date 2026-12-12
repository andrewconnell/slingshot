import { isValidSlug } from './slug';

export type ParsedPath =
  | { kind: 'root' }
  | { kind: 'link' | 'preview' | 'qr'; slug: string }
  | { kind: 'well-known'; name: string }
  | { kind: 'invalid' };

const INVALID: ParsedPath = { kind: 'invalid' };

function decode(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

/**
 * Classify a request pathname. Each segment is decoded exactly once.
 * The `+` and `+qr` suffixes are read from the raw segment, so an
 * encoded `%2B` is part of the slug (and so invalid).
 */
export function parsePath(pathname: string): ParsedPath {
  if (!pathname.startsWith('/')) return INVALID;
  if (pathname === '/') return { kind: 'root' };

  let rest = pathname.slice(1);
  if (rest.endsWith('/')) rest = rest.slice(0, -1);
  const segments = rest.split('/');

  if (segments[0] === '.well-known') {
    // exactly one non-empty name; nested names are not served
    if (segments.length !== 2) return INVALID;
    const name = decode(segments[1] as string);
    if (name === null || name === '' || name.includes('/')) return INVALID;
    return { kind: 'well-known', name };
  }

  if (segments.length !== 1) return INVALID;
  let raw = segments[0] as string;
  let kind: 'link' | 'preview' | 'qr' = 'link';
  if (raw.endsWith('+qr')) {
    kind = 'qr';
    raw = raw.slice(0, -3);
  } else if (raw.endsWith('+')) {
    kind = 'preview';
    raw = raw.slice(0, -1);
  }
  const slug = decode(raw);
  if (slug === null || !isValidSlug(slug)) return INVALID;
  return { kind, slug };
}
