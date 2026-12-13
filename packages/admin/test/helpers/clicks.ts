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
