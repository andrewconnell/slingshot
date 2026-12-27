import type { PlanCreateInput } from '../bulk/schemas';
import type { ServiceContext } from '../service/context';
import { ApiFailure } from '../service/errors';
import { shortUrlOf } from './read';

// The refusal for a create without a slug when domain already has a
// link with the same destination and UTM values, or null. A random slug
// never collides, so without this check creating the same CSV row twice
// makes two links. exceptIds are links to ignore. The newest match is
// named.
export async function duplicateRefusal(
  ctx: ServiceContext,
  domain: { id: string; hostname: string },
  input: Pick<PlanCreateInput, 'destination' | 'utm'>,
  exceptIds: readonly string[] = [],
): Promise<ApiFailure | null> {
  const { destination, utm } = input;
  // IS, not =, so an unset UTM value matches NULL
  const match = await ctx.env.DB.prepare(
    `SELECT slug FROM link
     WHERE domain_id = ? AND destination = ?
       AND utm_source IS ? AND utm_medium IS ? AND utm_campaign IS ?
       AND utm_term IS ? AND utm_content IS ?
       AND id NOT IN (SELECT value FROM json_each(?))
     ORDER BY created_at DESC, id DESC LIMIT 1`,
  )
    .bind(
      domain.id,
      destination,
      utm?.source ?? null,
      utm?.medium ?? null,
      utm?.campaign ?? null,
      utm?.term ?? null,
      utm?.content ?? null,
      JSON.stringify(exceptIds),
    )
    .first<{ slug: string }>();
  if (match === null) {
    return null;
  }
  return new ApiFailure(
    409,
    'possible_duplicate',
    `${shortUrlOf(domain.hostname, match.slug)} already has this destination and these UTM values. Remove the row, or give it a slug to create another link.`,
  );
}
