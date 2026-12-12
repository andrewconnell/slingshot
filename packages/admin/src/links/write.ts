import {
  expandSlugPattern,
  isValidSlug,
  normalizeHostname,
  parsePath,
  randomSlug,
} from '@andrewconnell/slingshot-core';
import { EMPTY_OG, fetchOpenGraph } from '../og/fetch';
import type { ServiceContext } from '../service/context';
import { rethrowAs, toD1Time } from '../service/d1-errors';
import { ApiFailure } from '../service/errors';
import { servableLinkRecord, syncLinkKv } from '../service/kv-sync';
import { changeLogStatement } from './change-log';
import { toLink, type AdminLinkRow } from './read';
import type { TemplateRow } from '../templates/lookup';
import { applyTemplate, resolveTarget } from './defaults';
import type { CreateLinkInput, Link } from './schemas';

// How many random slugs are tried before giving up. With 57^7 slugs a
// collision is rare; five in a row means the domain is nearly full.
export const RANDOM_SLUG_DRAWS = 5;
const RANDOM_SLUG_LENGTH = 7;

const slugTakenFailure = (slug: string, hostname: string) =>
  new ApiFailure(409, 'slug_taken', `${slug} is already a link on ${hostname}.`);

// Every slug a link gets, explicit or random, passes core's rule.
function assertValidSlug(slug: string): void {
  if (!isValidSlug(slug)) {
    throw new ApiFailure(
      400,
      'invalid_slug',
      'A slug is 1-128 characters from A-Z a-z 0-9 - _ . ~ and does not start with a dot.',
    );
  }
}

// True when the domain has a link with exactly this slug (slugs are
// case-sensitive), other than exceptLinkId.
export async function slugTaken(
  ctx: ServiceContext,
  domainId: string,
  slug: string,
  exceptLinkId?: string,
): Promise<boolean> {
  const row = await ctx.env.DB.prepare(
    'SELECT 1 FROM link WHERE domain_id = ? AND slug = ? AND id IS NOT ?',
  )
    .bind(domainId, slug, exceptLinkId ?? null)
    .first();
  return row !== null;
}

// The slug of a new link: the explicit one, else the template's
// pattern filled with the variables, each never altered (taken → 409);
// else a random one, redrawn while taken.
export async function pickSlug(
  ctx: ServiceContext,
  domain: { id: string; hostname: string },
  explicit: string | undefined,
  pattern: { template: TemplateRow; variables: Readonly<Record<string, string>> } | null,
): Promise<string> {
  let fixed = explicit;
  if (fixed !== undefined) {
    assertValidSlug(fixed);
  } else if (pattern?.template.slug_pattern != null) {
    const { template, variables } = pattern;
    const expanded = expandSlugPattern(template.slug_pattern!, variables);
    if (!expanded.ok) {
      throw new ApiFailure(
        400,
        'missing_variable',
        `Template ${template.name} needs: ${expanded.missing.join(', ')}.`,
      );
    }
    if (!isValidSlug(expanded.slug)) {
      throw new ApiFailure(
        400,
        'invalid_slug',
        `Template ${template.name} gives slug '${expanded.slug}', which is not a valid slug.`,
      );
    }
    fixed = expanded.slug;
  }
  if (fixed !== undefined) {
    if (await slugTaken(ctx, domain.id, fixed)) {
      throw slugTakenFailure(fixed, domain.hostname);
    }
    return fixed;
  }
  for (let draw = 0; draw < RANDOM_SLUG_DRAWS; draw++) {
    const slug = randomSlug(RANDOM_SLUG_LENGTH);
    assertValidSlug(slug);
    if (!(await slugTaken(ctx, domain.id, slug))) {
      return slug;
    }
  }
  throw new ApiFailure(
    409,
    'slug_taken',
    `No free random slug on ${domain.hostname} after ${RANDOM_SLUG_DRAWS} tries. Name a slug.`,
  );
}

// expiresAt after startsAt, and an expired destination only with an
// expiry. The dates are normalized ISO strings, so string order is
// time order.
export function checkSchedule(
  row: Pick<AdminLinkRow, 'starts_at' | 'expires_at' | 'expired_destination'>,
): void {
  if (row.starts_at !== null && row.expires_at !== null && row.expires_at <= row.starts_at) {
    throw new ApiFailure(400, 'invalid_schedule', 'expiresAt must be after startsAt.');
  }
  if (row.expired_destination !== null && row.expires_at === null) {
    throw new ApiFailure(400, 'invalid_schedule', 'expiredDestination needs expiresAt.');
  }
}

// A URL the link redirects to (its destination, or its expired
// destination) that is the link's own short URL, whatever the scheme,
// port, query or fragment. The host and path are read the way the
// redirect Worker reads a request (core's normalizeHostname and
// parsePath: trailing dot stripped, slug segment decoded, trailing
// slash ignored), so no other spelling of the short URL slips past.
// The preview (+) and QR (+qr) pages are not loops.
export function checkNoLoop(
  target: string,
  hostname: string,
  slug: string,
  field: 'destination' | 'expiredDestination',
): void {
  const url = new URL(target);
  const path = parsePath(url.pathname);
  if (
    normalizeHostname(url.hostname) === hostname &&
    path.kind === 'link' &&
    path.slug === slug
  ) {
    throw new ApiFailure(400, 'destination_loops', `The ${field} is this short link itself.`);
  }
}

// The tags of a link, for its write batch: each tag is created if the
// account lacks it, then paired with the link. Both inserts are guarded
// by the link's updated_at, so a conflicting write leaves no orphan tag.
export function tagStatements(
  db: D1Database,
  accountId: string,
  linkId: string,
  tags: string[],
  at: string,
  guardUpdatedAt: string,
): D1PreparedStatement[] {
  return tags.flatMap((name) => [
    db
      .prepare(
        `INSERT INTO tag (id, account_id, name, created_at)
         SELECT ?1, ?2, ?3, ?4
         WHERE EXISTS (SELECT 1 FROM link WHERE id = ?5 AND updated_at = ?6)
         ON CONFLICT (account_id, name) DO NOTHING`,
      )
      .bind(crypto.randomUUID(), accountId, name, at, linkId, guardUpdatedAt),
    db
      .prepare(
        `INSERT INTO link_tag (link_id, tag_id)
         SELECT ?1, id FROM tag WHERE account_id = ?2 AND name = ?3
           AND EXISTS (SELECT 1 FROM link WHERE id = ?1 AND updated_at = ?4)`,
      )
      .bind(linkId, accountId, name, guardUpdatedAt),
  ]);
}

export async function createLink(ctx: ServiceContext, request: CreateLinkInput): Promise<Link> {
  const { domain, template } = await resolveTarget(ctx, request);
  const input = applyTemplate(request, template, ctx.now);
  if (
    (input.shortioId !== undefined || input.createdAt !== undefined) &&
    input.source !== 'shortio-import'
  ) {
    throw new ApiFailure(
      400,
      'invalid_request',
      'shortioId and createdAt are only for source shortio-import.',
    );
  }
  const schedule = {
    starts_at: input.startsAt ?? null,
    expires_at: input.expiresAt ?? null,
    expired_destination: input.expiredDestination ?? null,
  };
  checkSchedule(schedule);
  const slug = await pickSlug(
    ctx,
    domain,
    input.slug,
    template === null ? null : { template, variables: input.variables ?? {} },
  );
  checkNoLoop(input.destination, domain.hostname, slug, 'destination');
  if (schedule.expired_destination !== null) {
    checkNoLoop(schedule.expired_destination, domain.hostname, slug, 'expiredDestination');
  }
  const og = input.openGraph === 'fetch' ? (await fetchOpenGraph(input.destination)).og : EMPTY_OG;

  const stamp = toD1Time(ctx.now);
  const row: AdminLinkRow = {
    id: crypto.randomUUID(),
    domain_id: domain.id,
    hostname: domain.hostname,
    slug,
    destination: input.destination,
    title: input.title ?? null,
    status: input.status ?? 302,
    utm_source: input.utm?.source ?? null,
    utm_medium: input.utm?.medium ?? null,
    utm_campaign: input.utm?.campaign ?? null,
    utm_term: input.utm?.term ?? null,
    utm_content: input.utm?.content ?? null,
    ...schedule,
    og_title: og.title,
    og_description: og.description,
    og_image: og.image,
    og_site_name: og.siteName,
    og_title_override: input.ogOverrides?.title ?? null,
    og_description_override: input.ogOverrides?.description ?? null,
    og_image_override: input.ogOverrides?.image ?? null,
    og_site_name_override: input.ogOverrides?.siteName ?? null,
    og_passthrough: input.ogPassthrough === true ? 1 : 0,
    health_status: null,
    health_http_status: null,
    health_checked_at: null,
    source: input.source,
    shortio_id: input.shortioId ?? null,
    // createdAt is already normalized by IsoDateTime
    created_at: input.createdAt ?? stamp,
    updated_at: stamp,
    tags: input.tags ?? [],
  };
  servableLinkRecord(row);
  const after = toLink(row);

  const db = ctx.env.DB;
  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO link (id, domain_id, slug, destination, title, status,
             utm_source, utm_medium, utm_campaign, utm_term, utm_content,
             starts_at, expires_at, expired_destination,
             og_title, og_description, og_image, og_site_name,
             og_title_override, og_description_override, og_image_override,
             og_site_name_override, og_passthrough,
             health_status, health_http_status, health_checked_at,
             source, shortio_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
             NULL, NULL, NULL, ?, ?, ?, ?)`,
        )
        .bind(
          row.id,
          row.domain_id,
          row.slug,
          row.destination,
          row.title,
          row.status,
          row.utm_source,
          row.utm_medium,
          row.utm_campaign,
          row.utm_term,
          row.utm_content,
          row.starts_at,
          row.expires_at,
          row.expired_destination,
          row.og_title,
          row.og_description,
          row.og_image,
          row.og_site_name,
          row.og_title_override,
          row.og_description_override,
          row.og_image_override,
          row.og_site_name_override,
          row.og_passthrough,
          row.source,
          row.shortio_id,
          row.created_at,
          row.updated_at,
        ),
      ...tagStatements(db, ctx.accountId, row.id, row.tags, stamp, stamp),
      changeLogStatement(db, {
        linkId: row.id,
        actor: ctx.actor,
        action: 'create',
        before: null,
        after,
        at: stamp,
        guardUpdatedAt: stamp,
      }),
    ]);
  } catch (err) {
    rethrowAs(err, [
      {
        kind: 'UNIQUE',
        target: 'link.shortio_id',
        failure: () =>
          new ApiFailure(409, 'shortio_id_taken', 'A link with that short.io id already exists.'),
      },
      {
        kind: 'UNIQUE',
        target: 'link.domain_id, link.slug',
        failure: () => slugTakenFailure(slug, domain.hostname),
      },
    ]);
  }
  await syncLinkKv(ctx.env, domain.hostname, slug, row);
  return after;
}
