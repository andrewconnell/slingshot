import { LINK_FROM, findAccountLink, linkNotFound, shortUrlOf, toLink } from '../links/read';
import type { ServiceContext } from '../service/context';
import { ApiFailure } from '../service/errors';
import { scopedLinkFilter } from './scope';
import type { Breakdowns, Stats, StatsQueryInput, TopLinks, TopLinksQueryInput } from './schemas';

export const MAX_RANGE_DAYS = 3660;
export const DEFAULT_RANGE_DAYS = 30;
export const BREAKDOWN_TOP = 20;

const DAY_MS = 86_400_000;

const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

// The inclusive UTC day range of a request. The default is the last 30
// days ending on today's UTC date. Both ends are real days (the Day
// schema), so Date.parse cannot fail here.
export function resolveRange(
  now: Date,
  from?: string,
  to?: string,
): { from: string; to: string } {
  const end = to ?? dayOf(now.getTime());
  const start = from ?? dayOf(Date.parse(`${end}T00:00:00.000Z`) - (DEFAULT_RANGE_DAYS - 1) * DAY_MS);
  if (start > end) {
    throw new ApiFailure(400, 'invalid_range', 'from must not be after to.');
  }
  const days = (Date.parse(`${end}T00:00:00.000Z`) - Date.parse(`${start}T00:00:00.000Z`)) / DAY_MS + 1;
  if (days > MAX_RANGE_DAYS) {
    throw new ApiFailure(400, 'invalid_range', `A range covers at most ${MAX_RANGE_DAYS} days.`);
  }
  return { from: start, to: end };
}

const LINK_SET = (where: string[]) =>
  `SELECT l.id ${LINK_FROM} WHERE ${where.map((w) => `(${w})`).join(' AND ')}`;

// The top BREAKDOWN_TOP values of every dimension over a set of
// click_breakdown rows, highest first, ties by value.
const breakdownSql = (linkSet: string, rowFilter: string) => `
  SELECT dimension, value, clicks FROM (
    SELECT dimension, value, SUM(clicks) AS clicks,
           ROW_NUMBER() OVER (
             PARTITION BY dimension ORDER BY SUM(clicks) DESC, value
           ) AS rank
      FROM click_breakdown
     WHERE link_id IN (${linkSet}) AND ${rowFilter}
     GROUP BY dimension, value
    HAVING SUM(clicks) > 0
  ) WHERE rank <= ${BREAKDOWN_TOP}
  ORDER BY dimension, clicks DESC, value`;

// The short.io cutover of each domain that has an in-scope link with
// short.io history: the domain's first day with edge clicks, over all
// of its links and all time (the redirect Worker records nothing for a
// domain before its DNS moves). A domain with no edge clicks yet has
// no group, so it is absent rather than listed with a null day. The
// alias is `cutover`, not `date`: a bare `date` in a HAVING or ORDER BY
// can resolve to the column c.date.
//
// Each link's first edge day is one lookup on the click_daily primary
// key (link_id, date, source): rows in date order, stopping at the
// first match. The short.io check stops at a link's first such row
// too, so neither scans a link's whole history.
const cutoverSql = (linkSet: string) => `
  SELECT d.hostname AS domain, MIN(f.first_edge) AS cutover
    FROM (
      SELECT l.domain_id AS domain_id,
             (SELECT c.date FROM click_daily c
               WHERE c.link_id = l.id AND c.source = 'edge' AND c.clicks > 0
               ORDER BY c.date LIMIT 1) AS first_edge
        FROM link l
       WHERE l.domain_id IN (
         SELECT hl.domain_id FROM link hl
          WHERE hl.id IN (${linkSet})
            AND EXISTS (
              SELECT 1 FROM click_daily h
               WHERE h.link_id = hl.id AND h.source = 'shortio' AND h.clicks > 0))
    ) f
    JOIN domain d ON d.id = f.domain_id
   WHERE f.first_edge IS NOT NULL
   GROUP BY d.id
   ORDER BY cutover, domain`;

function emptyBreakdowns(): Breakdowns {
  return { country: [], referrer_host: [], browser: [], os: [], device_class: [] };
}

interface BreakdownRow {
  dimension: string;
  value: string;
  clicks: number;
}

function breakdownsOf(rows: BreakdownRow[]): Breakdowns {
  const out = emptyBreakdowns();
  for (const row of rows) {
    // the table's CHECK keeps dimension to the five keys
    out[row.dimension as keyof Breakdowns].push({ value: row.value, clicks: row.clicks });
  }
  return out;
}

// Click statistics of one link, one tag or one domain over a range, from
// the roll-up tables only. Counts the account's current links and
// current tag membership.
export async function getStats(ctx: ServiceContext, query: StatsQueryInput): Promise<Stats> {
  const named = [query.link, query.tag, query.domain].filter((v) => v !== undefined);
  if (named.length !== 1) {
    throw new ApiFailure(400, 'invalid_request', 'Name exactly one of link, tag or domain.');
  }
  const { from, to } = resolveRange(ctx.now, query.from, query.to);

  let subject: Stats['subject'];
  let filter: { where: string[]; values: (string | number)[] };
  if (query.link !== undefined) {
    const row = await findAccountLink(ctx, query.link);
    if (row === null) {
      throw linkNotFound();
    }
    subject = { kind: 'link', id: row.id, shortUrl: toLink(row).shortUrl };
    filter = { where: ['d.account_id = ?', 'l.id = ?'], values: [ctx.accountId, row.id] };
  } else if (query.tag !== undefined) {
    filter = await scopedLinkFilter(ctx, { tag: query.tag });
    subject = { kind: 'tag', name: query.tag };
  } else {
    const scoped = await scopedLinkFilter(ctx, { domain: query.domain });
    filter = scoped;
    // the exactly-one check names a domain here, and resolveScope has
    // answered its stored hostname
    subject = { kind: 'domain', hostname: scoped.scope.domain! };
  }

  const linkSet = LINK_SET(filter.where);
  const db = ctx.env.DB;
  const [daily, dated, imported, cutovers] = await db.batch([
    db
      .prepare(
        `SELECT date, source, SUM(clicks) AS clicks FROM click_daily
          WHERE link_id IN (${linkSet}) AND date BETWEEN ? AND ?
          GROUP BY date, source HAVING SUM(clicks) > 0 ORDER BY date`,
      )
      .bind(...filter.values, from, to),
    db
      .prepare(breakdownSql(linkSet, "period <> 'all' AND period BETWEEN ? AND ?"))
      .bind(...filter.values, from, to),
    db
      .prepare(breakdownSql(linkSet, "period = 'all' AND source = 'shortio'"))
      .bind(...filter.values),
    db.prepare(cutoverSql(linkSet)).bind(...filter.values),
  ]);

  const days = new Map<string, { date: string; edge: number; shortio: number }>();
  const totals = { clicks: 0, edge: 0, shortio: 0 };
  for (const row of daily!.results as Array<{ date: string; source: 'edge' | 'shortio'; clicks: number }>) {
    const day = days.get(row.date) ?? { date: row.date, edge: 0, shortio: 0 };
    day[row.source] += row.clicks;
    days.set(row.date, day);
    totals[row.source] += row.clicks;
    totals.clicks += row.clicks;
  }
  return {
    subject,
    from,
    to,
    totals,
    daily: [...days.values()],
    cutovers: (cutovers!.results as Array<{ domain: string; cutover: string }>).map((row) => ({
      domain: row.domain,
      date: row.cutover,
    })),
    breakdowns: breakdownsOf(dated!.results as unknown as BreakdownRow[]),
    importedBreakdowns: breakdownsOf(imported!.results as unknown as BreakdownRow[]),
  };
}

// The account's links with clicks in the range, most clicks first (ties
// by id), optionally narrowed to a domain or a tag.
export async function getTopLinks(
  ctx: ServiceContext,
  query: TopLinksQueryInput,
): Promise<TopLinks> {
  const { from, to } = resolveRange(ctx.now, query.from, query.to);
  const { where, values } = await scopedLinkFilter(ctx, { domain: query.domain, tag: query.tag });
  const { results } = await ctx.env.DB.prepare(
    `SELECT l.id, d.hostname, l.slug, l.title, l.destination, SUM(c.clicks) AS clicks
       FROM click_daily c
       JOIN link l ON l.id = c.link_id
       JOIN domain d ON d.id = l.domain_id
      WHERE ${where.map((w) => `(${w})`).join(' AND ')} AND c.date BETWEEN ? AND ?
      GROUP BY l.id
     HAVING SUM(c.clicks) > 0
      ORDER BY clicks DESC, l.id
      LIMIT ?`,
  )
    .bind(...values, from, to, query.limit)
    .all<{
      id: string;
      hostname: string;
      slug: string;
      title: string | null;
      destination: string;
      clicks: number;
    }>();
  return {
    from,
    to,
    links: results.map((r) => ({
      id: r.id,
      shortUrl: shortUrlOf(r.hostname, r.slug),
      title: r.title,
      destination: r.destination,
      clicks: r.clicks,
    })),
  };
}
