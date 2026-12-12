/** Slug rules: A-Z a-z 0-9 - _ . ~, 1-128 chars, no leading dot. */
const SLUG_PATTERN = /^[A-Za-z0-9_~-][A-Za-z0-9._~-]{0,127}$/;

/**
 * Alphabet for generated slugs: no 0/O/1/l/I, so a slug read aloud or
 * off a screen is not mistaken for another.
 */
export const SLUG_ALPHABET =
  '23456789abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ';

/** Slugs are case-sensitive: `aB` and `ab` are different links. */
export function isValidSlug(slug: string): boolean {
  return SLUG_PATTERN.test(slug);
}

// Largest multiple of the alphabet length that fits in a byte. Bytes at
// or above it are discarded so every character is equally likely.
const BYTE_LIMIT =
  Math.floor(256 / SLUG_ALPHABET.length) * SLUG_ALPHABET.length;

// Caps the number of rng() calls. A byte is kept with probability
// 228/256, so a working source needs about `length` calls at worst and
// a handful more by chance. This cap is far above that and only
// stops a broken source from looping.
const MAX_DRAWS = 1000;

/**
 * Generate a random slug using rejection sampling (no modulo bias).
 * `rng` returns `n` random bytes; it is injectable for tests.
 */
export function randomSlug(
  length = 7,
  rng: (n: number) => Uint8Array = (n) =>
    crypto.getRandomValues(new Uint8Array(n)),
): string {
  if (!Number.isInteger(length) || length < 1 || length > 128) {
    throw new RangeError('length must be an integer from 1 to 128');
  }
  let out = '';
  let draws = 0;
  while (out.length < length) {
    if (++draws > MAX_DRAWS) {
      throw new Error(
        `randomSlug: the random source gave no usable bytes in ${MAX_DRAWS} draws`,
      );
    }
    for (const byte of rng(length - out.length)) {
      if (byte >= BYTE_LIMIT) continue;
      out += SLUG_ALPHABET[byte % SLUG_ALPHABET.length];
      if (out.length === length) break;
    }
  }
  return out;
}
