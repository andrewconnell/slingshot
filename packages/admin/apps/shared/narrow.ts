// Narrowing for data a view receives from outside (postMessage data,
// tool results), which is always unknown until checked.

/** A plain object (not null, not an array). */
export function isObj(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The string at `k`, or null when it is missing or not a string. */
export function str(o: Record<string, unknown>, k: string): string | null {
  const value = o[k];
  return typeof value === 'string' ? value : null;
}

/** The finite number at `k`, or null otherwise. */
export function num(o: Record<string, unknown>, k: string): number | null {
  const value = o[k];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * The string or explicit null at `k`; undefined when it is missing or of
 * another type.
 */
export function strOrNull(o: Record<string, unknown>, k: string): string | null | undefined {
  const value = o[k];
  return typeof value === 'string' || value === null ? value : undefined;
}

/** The array at `k`, or null when it is missing or not an array. */
export function arr(o: Record<string, unknown>, k: string): unknown[] | null {
  const value = o[k];
  return Array.isArray(value) ? (value as unknown[]) : null;
}
