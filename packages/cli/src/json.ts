export type Obj = Record<string, unknown>;

/** A plain JSON object: not null, not an array. */
export function isObj(x: unknown): x is Obj {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}
