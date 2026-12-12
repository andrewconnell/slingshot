import { describe, expect, it } from 'vitest';
import { isValidSlug, randomSlug, SLUG_ALPHABET } from '../src/slug';

describe('isValidSlug', () => {
  it.each(['7YpFM7', 'a', 'spfx-li', 'a.b~c_d', 'a'.repeat(128)])(
    'accepts %s',
    (slug) => {
      expect(isValidSlug(slug)).toBe(true);
    },
  );

  it.each([
    '',
    'a'.repeat(129),
    '.hidden',
    'a+b',
    'a/b',
    'a b',
    'é',
    'a%20b',
    'a\nb',
  ])('rejects %j', (slug) => {
    expect(isValidSlug(slug)).toBe(false);
  });

  it('accepts a dot that is not leading', () => {
    expect(isValidSlug('a.')).toBe(true);
  });

  it('accepts both cases and never folds them', () => {
    expect(isValidSlug('ABC')).toBe(true);
    expect(isValidSlug('abc')).toBe(true);
    expect(isValidSlug('aBc')).toBe(true);
  });
});

describe('randomSlug', () => {
  it('returns 7 characters from the alphabet by default', () => {
    for (let i = 0; i < 50; i++) {
      const slug = randomSlug();
      expect(slug).toHaveLength(7);
      for (const ch of slug) expect(SLUG_ALPHABET).toContain(ch);
      expect(isValidSlug(slug)).toBe(true);
    }
  });

  it('uses the documented alphabet', () => {
    expect(SLUG_ALPHABET).toBe(
      '23456789abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ',
    );
    expect(SLUG_ALPHABET).toHaveLength(57);
  });

  it('honors a custom length', () => {
    expect(randomSlug(12)).toHaveLength(12);
  });

  it('returns a fixed string for a fixed rng', () => {
    const rng = (n: number) => Uint8Array.from({ length: n }, (_, i) => i);
    expect(randomSlug(7, rng)).toBe('2345678');
  });

  it('maps bytes through modulo 57 below the cutoff', () => {
    // 227 % 57 = 56 (last char), 57 % 57 = 0 (first char)
    const rng = (n: number) => new Uint8Array(n).fill(227);
    expect(randomSlug(3, rng)).toBe('ZZZ');
    expect(randomSlug(3, (n) => new Uint8Array(n).fill(57))).toBe('222');
  });

  it('rejects bytes at or above 228 and draws again', () => {
    const calls: number[] = [];
    const rng = (n: number) => {
      calls.push(n);
      return calls.length === 1
        ? Uint8Array.from({ length: n }, () => 255)
        : Uint8Array.from({ length: n }, () => 0);
    };
    expect(randomSlug(7, rng)).toBe('2222222');
    expect(calls.length).toBeGreaterThan(1);
  });

  it('keeps accepted bytes from a partly rejected draw', () => {
    let first = true;
    const rng = (n: number) => {
      const out = new Uint8Array(n).fill(1);
      if (first) {
        first = false;
        out[0] = 228;
        out[1] = 255;
      }
      return out;
    };
    expect(randomSlug(4, rng)).toBe('3333');
  });

  it('throws instead of looping when the rng never yields a slug', () => {
    let calls = 0;
    const rng = (n: number) => {
      calls++;
      return new Uint8Array(n).fill(255);
    };
    expect(() => randomSlug(7, rng)).toThrow(/random source/);
    expect(calls).toBeGreaterThan(0);
    expect(calls).toBeLessThanOrEqual(1000);
  });

  it('rejects an invalid length', () => {
    expect(() => randomSlug(0)).toThrow(RangeError);
    expect(() => randomSlug(1.5)).toThrow(RangeError);
    expect(() => randomSlug(129)).toThrow(RangeError);
  });
});
