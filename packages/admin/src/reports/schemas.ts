import { z } from '@hono/zod-openapi';
import { Day, TagName } from '../service/schemas';

const DomainName = z.string().min(1).max(253);
const Limit = z.coerce.number().int().min(1).max(200).default(50);

// GET /reports/not-found: an optional domain, an inclusive UTC day
// range and a limit.
export const NotFoundQuery = z
  .object({
    domain: DomainName.optional(),
    from: Day.optional(),
    to: Day.optional(),
    limit: Limit,
  })
  .openapi('NotFoundQuery');

export type NotFoundQueryInput = z.output<typeof NotFoundQuery>;

// GET /reports/health: an optional narrowing by domain and tag, and a
// limit on the problem list.
export const HealthQuery = z
  .object({
    domain: DomainName.optional(),
    tag: TagName.optional(),
    limit: Limit,
  })
  .openapi('HealthQuery');

export type HealthQueryInput = z.output<typeof HealthQuery>;

export const NotFoundReportSchema = z
  .object({
    from: Day,
    to: Day,
    paths: z.array(
      z.object({
        domain: z.string(),
        path: z.string(),
        hits: z.number().int(),
        lastSeen: Day,
        lastReferrerHost: z.string().nullable(),
      }),
    ),
  })
  .openapi('NotFoundReport');

export type NotFoundReport = z.infer<typeof NotFoundReportSchema>;

export const HealthReportSchema = z
  .object({
    total: z.number().int(),
    checked: z.number().int(),
    unchecked: z.number().int(),
    byStatus: z.array(z.object({ status: z.string(), links: z.number().int() })),
    schedule: z.object({
      active: z.number().int(),
      scheduled: z.number().int(),
      expired: z.number().int(),
    }),
    problems: z.array(
      z.object({
        id: z.string(),
        shortUrl: z.string(),
        destination: z.string(),
        health: z.object({
          status: z.string(),
          httpStatus: z.number().int().nullable(),
          checkedAt: z.string().nullable(),
        }),
      }),
    ),
  })
  .openapi('HealthReport');

export type HealthReport = z.infer<typeof HealthReportSchema>;
