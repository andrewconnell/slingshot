import { LINK_COLUMNS, LINK_FROM, linkFilterSql, rowFromD1, toLink } from '../links/read';
import type { LinkFilterInput } from '../links/schemas';
import type { ServiceContext } from '../service/context';
import { ApiFailure } from '../service/errors';
import { BOM, serializeCsv } from './codec';
import { CSV_COLUMNS, linkCells } from './columns';
import { CSV_EXPORT_MAX_LINKS } from './schemas';

// The links a filter matches (at most CSV_EXPORT_MAX_LINKS), newest
// first, as CSV text with a BOM. A filter no link can match gives the
// header line only.
export async function exportCsv(
  ctx: ServiceContext,
  filter: LinkFilterInput,
): Promise<{ csv: string; rows: number }> {
  const sql = linkFilterSql(ctx, filter);
  const links = [];
  if (sql !== null) {
    const { results } = await ctx.env.DB.prepare(
      `SELECT ${LINK_COLUMNS} ${LINK_FROM} WHERE ${sql.where.map((w) => `(${w})`).join(' AND ')}
       ORDER BY l.created_at DESC, l.id DESC LIMIT ?`,
    )
      .bind(...sql.values, CSV_EXPORT_MAX_LINKS + 1)
      .all();
    links.push(...results.map(rowFromD1).map(toLink));
  }
  if (links.length > CSV_EXPORT_MAX_LINKS) {
    throw new ApiFailure(
      400,
      'too_many_links',
      `More than ${CSV_EXPORT_MAX_LINKS} links match. Narrow the filter.`,
    );
  }
  return { csv: BOM + serializeCsv([CSV_COLUMNS, ...links.map(linkCells)]), rows: links.length };
}
