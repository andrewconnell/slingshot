import { z } from '@hono/zod-openapi';
import { Day, TagName } from '../service/schemas';

const DomainName = z.string().min(1).max(253);

// GET /stats: exactly one of link, tag or domain (the service checks),
// and an optional inclusive UTC day range.
export const StatsQuery = z
  .object({
    link: z.uuid().optional(),
    tag: TagName.optional(),
    domain: DomainName.optional(),
    from: Day.optional(),
    to: Day.optional(),
  })
  .openapi('StatsQuery');

export type StatsQueryInput = z.output<typeof StatsQuery>;

// GET /stats/top-links: the range, an optional narrowing and a limit.
export const TopLinksQuery = z
  .object({
    from: Day.optional(),
    to: Day.optional(),
    domain: DomainName.optional(),
    tag: TagName.optional(),
    limit: z.coerce.number().int().min(1).max(100).default(10),
  })
  .openapi('TopLinksQuery');

export type TopLinksQueryInput = z.output<typeof TopLinksQuery>;

const BreakdownRows = z.array(z.object({ value: z.string(), clicks: z.number().int() }));

// One key per click_breakdown dimension (BREAKDOWN_DIMENSIONS).
export const BreakdownsSchema = z.object({
  country: BreakdownRows,
  referrer_host: BreakdownRows,
  browser: BreakdownRows,
  os: BreakdownRows,
  device_class: BreakdownRows,
});

export type Breakdowns = z.infer<typeof BreakdownsSchema>;

const Subject = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('link'), id: z.string(), shortUrl: z.string() }),
  z.object({ kind: z.literal('tag'), name: z.string() }),
  z.object({ kind: z.literal('domain'), hostname: z.string() }),
]);

export const StatsSchema = z
  .object({
    subject: Subject,
    from: Day,
    to: Day,
    totals: z.object({
      clicks: z.number().int(),
      edge: z.number().int(),
      shortio: z.number().int(),
    }),
    daily: z.array(z.object({ date: Day, edge: z.number().int(), shortio: z.number().int() })),
    // per domain with short.io history in scope, its first edge day
    cutovers: z.array(z.object({ domain: z.string(), date: Day })),
    breakdowns: BreakdownsSchema,
    importedBreakdowns: BreakdownsSchema,
  })
  .openapi('Stats');

export type Stats = z.infer<typeof StatsSchema>;

export const TopLinksSchema = z
  .object({
    from: Day,
    to: Day,
    links: z.array(
      z.object({
        id: z.string(),
        shortUrl: z.string(),
        title: z.string().nullable(),
        destination: z.string(),
        clicks: z.number().int(),
      }),
    ),
  })
  .openapi('TopLinks');

export type TopLinks = z.infer<typeof TopLinksSchema>;
