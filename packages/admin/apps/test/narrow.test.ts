import { describe, expect, it } from 'vitest';
import { arr, isObj, num, str, strOrNull } from '../shared/narrow';

const o: Record<string, unknown> = {
  s: 'text',
  empty: '',
  n: 3,
  zero: 0,
  inf: Number.POSITIVE_INFINITY,
  nan: Number.NaN,
  nil: null,
  list: [1, 'a'],
  obj: { a: 1 },
  bool: true,
};

describe('isObj', () => {
  it('is true for a plain object only', () => {
    expect(isObj({})).toBe(true);
    expect(isObj({ a: 1 })).toBe(true);
    expect(isObj(null)).toBe(false);
    expect(isObj(undefined)).toBe(false);
    expect(isObj([])).toBe(false);
    expect(isObj('x')).toBe(false);
    expect(isObj(1)).toBe(false);
  });
});

describe('str', () => {
  it('returns a string value, empty included', () => {
    expect(str(o, 's')).toBe('text');
    expect(str(o, 'empty')).toBe('');
  });

  it('returns null for a missing or wrong-typed key', () => {
    expect(str(o, 'missing')).toBeNull();
    expect(str(o, 'n')).toBeNull();
    expect(str(o, 'nil')).toBeNull();
    expect(str(o, 'obj')).toBeNull();
  });
});

describe('num', () => {
  it('returns a finite number, zero included', () => {
    expect(num(o, 'n')).toBe(3);
    expect(num(o, 'zero')).toBe(0);
  });

  it('returns null for a missing, wrong-typed or non-finite key', () => {
    expect(num(o, 'missing')).toBeNull();
    expect(num(o, 's')).toBeNull();
    expect(num(o, 'inf')).toBeNull();
    expect(num(o, 'nan')).toBeNull();
    expect(num(o, 'nil')).toBeNull();
  });
});

describe('strOrNull', () => {
  it('returns a string or an explicit null', () => {
    expect(strOrNull(o, 's')).toBe('text');
    expect(strOrNull(o, 'nil')).toBeNull();
  });

  it('returns undefined for a missing or wrong-typed key', () => {
    expect(strOrNull(o, 'missing')).toBeUndefined();
    expect(strOrNull(o, 'n')).toBeUndefined();
    expect(strOrNull(o, 'bool')).toBeUndefined();
  });
});

describe('arr', () => {
  it('returns an array value', () => {
    expect(arr(o, 'list')).toEqual([1, 'a']);
  });

  it('returns null for a missing or wrong-typed key', () => {
    expect(arr(o, 'missing')).toBeNull();
    expect(arr(o, 'obj')).toBeNull();
    expect(arr(o, 's')).toBeNull();
  });
});
