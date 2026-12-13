import { env } from 'cloudflare:workers';

type Source = 'edge' | 'shortio';

// Inserts click_daily rows directly. Stands in for #5's import and #9's
// nightly roll-up; these tables are not under the services rule.
export async function seedDaily(
  linkId: string,
  rows: Array<[date: string, source: Source, clicks: number]>,
): Promise<void> {
  await env.DB.batch(
    rows.map(([date, source, clicks]) =>
      env.DB.prepare(
        'INSERT INTO click_daily (link_id, date, source, clicks) VALUES (?, ?, ?, ?)',
      ).bind(linkId, date, source, clicks),
    ),
  );
}

// Inserts click_breakdown rows directly, with the same standing.
export async function seedBreakdown(
  linkId: string,
  rows: Array<[period: string, dimension: string, value: string, source: Source, clicks: number]>,
): Promise<void> {
  await env.DB.batch(
    rows.map(([period, dimension, value, source, clicks]) =>
      env.DB.prepare(
        `INSERT INTO click_breakdown (link_id, period, dimension, value, source, clicks)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).bind(linkId, period, dimension, value, source, clicks),
    ),
  );
}

// Inserts not_found_daily rows directly. Stands in for #9's nightly
// roll-up of the redirect Worker's not-found counts.
export async function seedNotFound(
  domainId: string,
  rows: Array<[path: string, date: string, hits: number, lastReferrerHost: string | null]>,
): Promise<void> {
  await env.DB.batch(
    rows.map(([path, date, hits, lastReferrerHost]) =>
      env.DB.prepare(
        `INSERT INTO not_found_daily (domain_id, path, date, hits, last_referrer_host)
         VALUES (?, ?, ?, ?, ?)`,
      ).bind(domainId, path, date, hits, lastReferrerHost),
    ),
  );
}

// Sets a link's health columns directly. Stands in for #9's health
// check; no other column changes.
export async function setHealth(
  linkId: string,
  status: string | null,
  httpStatus: number | null,
  checkedAt: string | null,
): Promise<void> {
  await env.DB.prepare(
    `UPDATE link SET health_status = ?, health_http_status = ?, health_checked_at = ?
      WHERE id = ?`,
  )
    .bind(status, httpStatus, checkedAt, linkId)
    .run();
}
