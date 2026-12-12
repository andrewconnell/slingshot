import { z } from '@hono/zod-openapi';
import type { ServiceContext } from '../service/context';
import { ApiFailure } from '../service/errors';

// z comes from @hono/zod-openapi: the one zod copy the admin uses.
export const TagSchema = z
  .object({ name: z.string(), linkCount: z.number().int() })
  .openapi('Tag');

export type Tag = z.infer<typeof TagSchema>;

interface TagRow {
  id: string;
  link_count: number;
}

// Every tag of the account with the number of links carrying it, in
// binary name order (case preserved, so `Social` sorts before `social`).
export async function listTags(ctx: ServiceContext): Promise<Tag[]> {
  const { results } = await ctx.env.DB.prepare(
    `SELECT t.name, count(lt.link_id) AS link_count
       FROM tag t LEFT JOIN link_tag lt ON lt.tag_id = t.id
      WHERE t.account_id = ?
      GROUP BY t.id
      ORDER BY t.name`,
  )
    .bind(ctx.accountId)
    .all<{ name: string; link_count: number }>();
  return results.map((row) => ({ name: row.name, linkCount: row.link_count }));
}

// Deletes a tag only while no link carries it. Tags are not in KV and
// an unused tag changes no link, so there is no KV write and no
// change_log row.
export async function deleteTag(ctx: ServiceContext, name: string): Promise<void> {
  const row = await ctx.env.DB.prepare(
    `SELECT t.id, count(lt.link_id) AS link_count
       FROM tag t LEFT JOIN link_tag lt ON lt.tag_id = t.id
      WHERE t.account_id = ? AND t.name = ?
      GROUP BY t.id`,
  )
    .bind(ctx.accountId, name)
    .first<TagRow>();
  if (row === null) {
    throw new ApiFailure(404, 'not_found', 'No such tag.');
  }
  const n = row.link_count;
  if (n > 0) {
    throw new ApiFailure(
      409,
      'tag_in_use',
      n === 1
        ? `Tag ${name} is on 1 link. Remove it from it first.`
        : `Tag ${name} is on ${n} links. Remove it from them first.`,
    );
  }
  // the NOT EXISTS keeps a link tagged since the read from losing its tag
  const [result] = await ctx.env.DB.batch([
    ctx.env.DB.prepare(
      `DELETE FROM tag
        WHERE id = ? AND account_id = ?
          AND NOT EXISTS (SELECT 1 FROM link_tag WHERE tag_id = ?)`,
    ).bind(row.id, ctx.accountId, row.id),
  ]);
  if (result!.meta.changes === 0) {
    throw new ApiFailure(
      409,
      'tag_in_use',
      `Tag ${name} was put on a link meanwhile. Remove it from the links first.`,
    );
  }
}
