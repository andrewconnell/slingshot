import {
  isHostname,
  isHttpUrl,
  isIsoDateTime,
  normalizeHostname,
  type UtmKey,
} from '@andrewconnell/slingshot-core';
// The z of @hono/zod-openapi (it adds .openapi()), so there is one zod
// copy in the bundle.
import { z } from '@hono/zod-openapi';

// The schemas shared by the resources. Only HttpUrl (and the OpenGraph
// fetcher) produce URL values, and only IsoDateTime (and toD1Time)
// produce date values, so everything written to D1 is normalized.

// Control characters, refused in tag names and breakdown values.
export const CONTROL = /[\u0000-\u001f\u007f]/;

// An http or https URL, stored and returned as its href (printable
// ASCII). Control characters and surrounding spaces are refused before
// parsing, because the URL parser silently drops tab, CR and LF.
export const HttpUrl = z
  .string()
  .refine((v) => !CONTROL.test(v) && v === v.trim(), {
    message: 'must not contain control characters or surrounding spaces',
  })
  .transform((v, ctx) => {
    try {
      return new URL(v).href;
    } catch {
      ctx.addIssue({ code: 'custom', message: 'must be an http or https URL' });
      return z.NEVER;
    }
  })
  .refine((href) => isHttpUrl(href), { message: 'must be an http or https URL' })
  .refine((href) => href.length <= 2048, {
    message: 'must be at most 2048 characters once normalized',
  })
  .openapi({ format: 'uri' });

// An ISO 8601 date-time with an offset, stored and returned in UTC with
// milliseconds. The output is checked again: a far offset can move the
// UTC year outside 0000-9999.
export const IsoDateTime = z
  .string()
  .refine((v) => isIsoDateTime(v), {
    message: 'must be an ISO 8601 date-time with an offset',
  })
  .transform((v) => new Date(v).toISOString())
  .refine((v) => isIsoDateTime(v), {
    message: 'must fall between the years 0000 and 9999 in UTC',
  })
  .openapi({ format: 'date-time' });

// A UTC calendar day, `YYYY-MM-DD`. An impossible month or day makes an
// invalid Date, which cannot be printed, so the guard comes first.
export const Day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    (v) =>
      !Number.isNaN(Date.parse(`${v}T00:00:00.000Z`)) &&
      new Date(`${v}T00:00:00.000Z`).toISOString().slice(0, 10) === v,
    'must be a day such as 2026-12-13',
  );

export const TagName = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine((v) => !CONTROL.test(v), { message: 'must not contain control characters' });

// At most 20 tags; duplicates dropped, first seen first.
export const TagList = z
  .array(TagName)
  .max(20)
  .transform((tags) => [...new Set(tags)]);

export const UTM_KEYS = [
  'source',
  'medium',
  'campaign',
  'term',
  'content',
] as const satisfies readonly UtmKey[];

const UtmValue = z.string().min(1).max(200).nullable();

// A change to some UTM values; null clears one.
export const UtmPatch = z.strictObject({
  source: UtmValue.optional(),
  medium: UtmValue.optional(),
  campaign: UtmValue.optional(),
  term: UtmValue.optional(),
  content: UtmValue.optional(),
});

export const UtmSchema = z
  .object({
    source: z.string().nullable(),
    medium: z.string().nullable(),
    campaign: z.string().nullable(),
    term: z.string().nullable(),
    content: z.string().nullable(),
  })
  .openapi('Utm');

// A hostname as a caller types it (Unicode allowed), normalized to
// lowercase punycode with no trailing dot, or null. IP addresses,
// single labels and anything with a path, query, fragment, user or
// port are refused. A backslash is refused too: new URL reads it as a
// slash.
export function parseHostnameInput(input: string): string | null {
  if (input === '' || /[/\\?#@:\s]/.test(input)) {
    return null;
  }
  let hostname: string;
  try {
    hostname = normalizeHostname(new URL(`https://${input}`).hostname);
  } catch {
    return null;
  }
  const last = hostname.slice(hostname.lastIndexOf('.') + 1);
  return isHostname(hostname) && !/^\d+$/.test(last) ? hostname : null;
}
