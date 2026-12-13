import { ACTIVE_SQL, EXPIRED_SQL, LINK_FROM, SCHEDULED_SQL, shortUrlOf } from '../links/read';
import type { ServiceContext } from '../service/context';
import { toD1Time } from '../service/d1-errors';
import { resolveScope, scopedLinkFilter } from '../stats/scope';
import { resolveRange } from '../stats/service';
import type {
  HealthQueryInput,
  HealthReport,
  NotFoundQueryInput,
  NotFoundReport,
} from './schemas';

// The health_status the health check writes for a healthy destination
// (#9). Any other non-null status is a problem.
export const HEALTHY_STATUS = 'ok';

// The paths that answered not found, per domain, over an inclusive UTC
// day range (default: the last 30 days): hits summed, the latest day
// with hits, and that day's referrer host. Most hits first, ties by
// hostname then path. Counts only the account's current domains.
export async function getNotFoundReport(
  ctx: ServiceContext,
  query: NotFoundQueryInput,
): Promise<NotFoundReport> {
  const { from, to } = resolveRange(ctx.now, query.from, query.to);
  const { domain } = await resolveScope(ctx, { domain: query.domain });
  const { results } = await ctx.env.DB.prepare(
    `SELECT d.hostname, n.path, SUM(n.hits) AS hits, MAX(n.date) AS last_seen,
            n.last_referrer_host
       FROM not_found_daily n
       JOIN domain d ON d.id = n.domain_id
      WHERE d.account_id = ? AND (? IS NULL OR d.hostname = ?)
        AND n.date BETWEEN ? AND ? AND n.hits > 0
      GROUP BY n.domain_id, n.path
      ORDER BY hits DESC, d.hostname, n.path
      LIMIT ?`,
  )
    .bind(ctx.accountId, domain ?? null, domain ?? null, from, to, query.limit)
    .all<{
      hostname: string;
      path: string;
      hits: number;
      last_seen: string;
      last_referrer_host: string | null;
    }>();
  return {
    from,
    to,
    paths: results.map((r) => ({
      domain: r.hostname,
      path: r.path,
      hits: r.hits,
      lastSeen: r.last_seen,
      lastReferrerHost: r.last_referrer_host,
    })),
  };
}

// Health and schedule counts over the account's links, optionally
// narrowed to a domain or tag, and the links whose last check found a
// problem, newest check first.
export async function getHealthReport(
  ctx: ServiceContext,
  query: HealthQueryInput,
): Promise<HealthReport> {
  const { where, values } = await scopedLinkFilter(ctx, { domain: query.domain, tag: query.tag });
  const filter = where.map((w) => `(${w})`).join(' AND ');
  const now = toD1Time(ctx.now);
  const db = ctx.env.DB;
  const [counts, statuses, problems] = await db.batch([
    db
      .prepare(
        `SELECT COUNT(*) AS total,
                COALESCE(SUM(l.health_status IS NOT NULL), 0) AS checked,
                COALESCE(SUM(CASE WHEN ${ACTIVE_SQL} THEN 1 ELSE 0 END), 0) AS active,
                COALESCE(SUM(CASE WHEN ${SCHEDULED_SQL} THEN 1 ELSE 0 END), 0) AS scheduled,
                COALESCE(SUM(CASE WHEN ${EXPIRED_SQL} THEN 1 ELSE 0 END), 0) AS expired
           ${LINK_FROM} WHERE ${filter}`,
      )
      .bind(now, now, now, now, ...values),
    db
      .prepare(
        `SELECT l.health_status AS status, COUNT(*) AS links
           ${LINK_FROM} WHERE ${filter} AND l.health_status IS NOT NULL
          GROUP BY l.health_status ORDER BY l.health_status`,
      )
      .bind(...values),
    db
      .prepare(
        `SELECT l.id, d.hostname, l.slug, l.destination, l.health_status,
                l.health_http_status, l.health_checked_at
           ${LINK_FROM} WHERE ${filter}
            AND l.health_status IS NOT NULL AND l.health_status <> ?
          ORDER BY l.health_checked_at DESC, l.id
          LIMIT ?`,
      )
      .bind(...values, HEALTHY_STATUS, query.limit),
  ]);
  // an aggregate without GROUP BY always answers one row
  const row = counts!.results[0] as {
    total: number;
    checked: number;
    active: number;
    scheduled: number;
    expired: number;
  };
  return {
    total: row.total,
    checked: row.checked,
    unchecked: row.total - row.checked,
    byStatus: (statuses!.results as Array<{ status: string; links: number }>).map((r) => ({
      status: r.status,
      links: r.links,
    })),
    schedule: { active: row.active, scheduled: row.scheduled, expired: row.expired },
    problems: (
      problems!.results as Array<{
        id: string;
        hostname: string;
        slug: string;
        destination: string;
        health_status: string;
        health_http_status: number | null;
        health_checked_at: string | null;
      }>
    ).map((r) => ({
      id: r.id,
      shortUrl: shortUrlOf(r.hostname, r.slug),
      destination: r.destination,
      health: {
        status: r.health_status,
        httpStatus: r.health_http_status,
        checkedAt: r.health_checked_at,
      },
    })),
  };
}
