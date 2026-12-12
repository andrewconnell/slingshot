import { isValidSlug } from './slug';

/** One `{name}` placeholder: a lowercase name of 1-32 characters. */
export const SLUG_VARIABLE = /\{([a-z][a-z0-9_]{0,31})\}/;

// The global copy for matchAll and replace, which reset lastIndex
// themselves. Exporting it would let test() or exec() keep state.
const SLUG_VARIABLES = new RegExp(SLUG_VARIABLE.source, 'g');

/** The distinct variable names of a slug pattern, first seen first. */
export function slugPatternVariables(pattern: string): string[] {
  const names = new Set<string>();
  for (const match of pattern.matchAll(SLUG_VARIABLES)) {
    names.add(match[1]!);
  }
  return [...names];
}

/**
 * True when the pattern is a valid slug once every `{name}` is replaced
 * by a letter and no stray brace is left.
 */
export function isValidSlugPattern(pattern: string): boolean {
  const probe = pattern.replace(SLUG_VARIABLES, 'a');
  return !/[{}]/.test(probe) && isValidSlug(probe);
}

/**
 * Substitute variable values into a pattern, verbatim. The result is
 * not validated: the caller checks it with `isValidSlug`.
 */
export function expandSlugPattern(
  pattern: string,
  vars: Readonly<Record<string, string>>,
): { ok: true; slug: string } | { ok: false; missing: string[] } {
  const missing = slugPatternVariables(pattern).filter(
    (name) => !Object.hasOwn(vars, name),
  );
  if (missing.length > 0) return { ok: false, missing };
  return {
    ok: true,
    slug: pattern.replace(SLUG_VARIABLES, (_, name: string) => vars[name]!),
  };
}

/** The ISO 8601 duration components this service accepts. */
export interface IsoDuration {
  years: number;
  months: number;
  weeks: number;
  days: number;
  hours: number;
  minutes: number;
}

// At most 4 digits per component keeps the arithmetic far inside the
// range of Date; the caller still checks the year of the result.
const ISO_DURATION =
  /^P(?!$)(?:(\d{1,4})Y)?(?:(\d{1,4})M)?(?:(\d{1,4})W)?(?:(\d{1,4})D)?(?:T(?=\d)(?:(\d{1,4})H)?(?:(\d{1,4})M)?)?$/;

/** Parse a duration such as `P30D` or `P1DT2H30M`, or null. */
export function parseIsoDuration(text: string): IsoDuration | null {
  const m = ISO_DURATION.exec(text);
  if (!m) return null;
  const [years, months, weeks, days, hours, minutes] = m
    .slice(1, 7)
    .map((part) => Number(part ?? 0)) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  return { years, months, weeks, days, hours, minutes };
}

/**
 * Add a duration in UTC: years and months first, clamping to the end
 * of the month (Jan 31 + P1M is Feb 28 or 29), then weeks, days,
 * hours and minutes.
 */
export function addIsoDuration(start: Date, d: IsoDuration): Date {
  const months =
    start.getUTCFullYear() * 12 +
    start.getUTCMonth() +
    d.years * 12 +
    d.months;
  const year = Math.floor(months / 12);
  const month = months % 12;
  // setUTCFullYear, not Date.UTC: Date.UTC maps years 0-99 to 19xx
  const end = new Date(0);
  end.setUTCFullYear(year, month + 1, 0);
  const lastDay = end.getUTCDate();
  const shifted = new Date(start);
  shifted.setUTCFullYear(year, month, Math.min(start.getUTCDate(), lastDay));
  return new Date(
    shifted.getTime() +
      ((d.weeks * 7 + d.days) * 24 + d.hours) * 3_600_000 +
      d.minutes * 60_000,
  );
}
