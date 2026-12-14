import {
  expandSlugPattern,
  isValidSlug,
  normalizeHostname,
  parsePath,
  randomSlug,
} from '@andrewconnell/slingshot-core';
import { findAccountDomain } from '../domains/service';
import { EMPTY_OG, fetchOpenGraph, type OgData } from '../og/fetch';
import type { ServiceContext } from '../service/context';
import { rethrowAs, toD1Time } from '../service/d1-errors';
import { ApiFailure } from '../service/errors';
import {
  removeLinkKv,
  scheduleLinkReconcile,
  servableLinkRecord,
  syncLinkKv,
} from '../service/kv-sync';
import { UTM_KEYS } from '../service/schemas';
import { changeLogStatement } from './change-log';
import { findAccountLink, linkNotFound, toLink, type AdminLinkRow } from './read';
import type { TemplateRow } from '../templates/lookup';
import { applyTemplate, resolveTarget, unknownDomain } from './defaults';
import type { CreateLinkInput, Link, UpdateLinkInput } from './schemas';

// How many random slugs are tried before giving up. With 57^7 slugs a
// collision is rare; five in a row means the domain is nearly full.
export const RANDOM_SLUG_DRAWS = 5;
const RANDOM_SLUG_LENGTH = 7;

export const slugTakenFailure = (slug: string, hostname: string) =>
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
// account lacks it, then paired with the link. Both inserts run only if
// the write's change_log row (writeId) exists, so a conflicting write
// leaves no orphan tag.
export function tagStatements(
  db: D1Database,
  accountId: string,
  linkId: string,
  tags: string[],
  at: string,
  writeId: string,
): D1PreparedStatement[] {
  return tags.flatMap((name) => [
    db
      .prepare(
        `INSERT INTO tag (id, account_id, name, created_at)
         SELECT ?1, ?2, ?3, ?4
         WHERE EXISTS (SELECT 1 FROM change_log WHERE id = ?5)
         ON CONFLICT (account_id, name) DO NOTHING`,
      )
      .bind(crypto.randomUUID(), accountId, name, at, writeId),
    db
      .prepare(
        `INSERT INTO link_tag (link_id, tag_id)
         SELECT ?1, id FROM tag WHERE account_id = ?2 AND name = ?3
           AND EXISTS (SELECT 1 FROM change_log WHERE id = ?4)`,
      )
      .bind(linkId, accountId, name, writeId),
  ]);
}

// How a caller such as a bulk confirm ties a new link to its batch:
// batchId is written to the create's change_log row.
export interface CreateLinkOptions {
  batchId?: string;
}

export async function createLink(
  ctx: ServiceContext,
  request: CreateLinkInput,
  options: CreateLinkOptions = {},
): Promise<Link> {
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
  const writeId = crypto.randomUUID();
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
      changeLogStatement(db, {
        id: writeId,
        linkId: row.id,
        actor: ctx.actor,
        action: 'create',
        before: null,
        after,
        at: stamp,
        guardUpdatedAt: stamp,
        batchId: options.batchId,
      }),
      ...tagStatements(db, ctx.accountId, row.id, row.tags, stamp, writeId),
    ]);
  } catch (err) {
    rethrowAs(err, [
      // the domain was deleted after the lookup
      { kind: 'FOREIGN KEY', failure: unknownDomain },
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

const conflictFailure = () =>
  new ApiFailure(
    409,
    'conflict',
    'The link changed while you were editing it. Fetch it and try again.',
  );

// The stamp of a change to a link last changed at previous: now, or 1 ms
// after previous when the clock is not past it, so every change gets a
// new updated_at and its change_log row never sorts before it.
function nextStamp(now: Date, previous: string): string {
  return toD1Time(new Date(Math.max(now.getTime(), Date.parse(previous) + 1)));
}

// The patch's value, or the current one when the key is absent (null is
// a value: it clears the field).
function patched<T>(value: T | undefined, current: T): T {
  return value === undefined ? current : value;
}

// How a caller such as a bulk confirm binds a change to what it saw:
// expectUpdatedAt refuses the change (409 conflict) unless the link
// still has that updated_at, and batchId is written to the change_log
// row's batch_id.
export interface UpdateLinkOptions {
  expectUpdatedAt?: string;
  batchId?: string;
}

// A partial change (Decision 10): the merged row is checked like a new
// one, then written in one batch: the change_log row first, guarded by
// the updated_at read here, then the link and its tags, guarded on that
// row. A change that leaves the link as it was writes nothing.
export async function updateLink(
  ctx: ServiceContext,
  id: string,
  input: UpdateLinkInput,
  options: UpdateLinkOptions = {},
): Promise<Link> {
  if (Object.values(input).every((value) => value === undefined)) {
    throw new ApiFailure(400, 'invalid_request', 'Send at least one field to change.');
  }
  const old = await findAccountLink(ctx, id);
  if (old === null) {
    throw linkNotFound();
  }
  // the batch below is guarded by old.updated_at, so a change landing
  // after this check is refused there too
  if (options.expectUpdatedAt !== undefined && old.updated_at !== options.expectUpdatedAt) {
    throw conflictFailure();
  }
  let domain = { id: old.domain_id, hostname: old.hostname };
  if (input.domain !== undefined) {
    const found = await findAccountDomain(ctx, input.domain);
    if (found === null) {
      throw unknownDomain();
    }
    domain = { id: found.id, hostname: found.hostname };
  }
  if (input.slug !== undefined) {
    assertValidSlug(input.slug);
  }

  const overrides = input.ogOverrides ?? {};
  const merged: AdminLinkRow = {
    ...old,
    domain_id: domain.id,
    hostname: domain.hostname,
    slug: patched(input.slug, old.slug),
    destination: patched(input.destination, old.destination),
    title: patched(input.title, old.title),
    status: patched(input.status, old.status),
    starts_at: patched(input.startsAt, old.starts_at),
    expires_at: patched(input.expiresAt, old.expires_at),
    expired_destination: patched(input.expiredDestination, old.expired_destination),
    og_title_override: patched(overrides.title, old.og_title_override),
    og_description_override: patched(overrides.description, old.og_description_override),
    og_image_override: patched(overrides.image, old.og_image_override),
    og_site_name_override: patched(overrides.siteName, old.og_site_name_override),
    og_passthrough: patched(input.ogPassthrough, old.og_passthrough === 1) ? 1 : 0,
    tags: patched(input.tags, old.tags),
  };
  for (const key of UTM_KEYS) {
    merged[`utm_${key}`] = patched(input.utm?.[key], old[`utm_${key}`]);
  }

  checkSchedule(merged);
  checkNoLoop(merged.destination, merged.hostname, merged.slug, 'destination');
  if (merged.expired_destination !== null) {
    checkNoLoop(merged.expired_destination, merged.hostname, merged.slug, 'expiredDestination');
  }
  const moved = merged.hostname !== old.hostname || merged.slug !== old.slug;
  if (moved && (await slugTaken(ctx, merged.domain_id, merged.slug, id))) {
    throw slugTakenFailure(merged.slug, merged.hostname);
  }

  // The fetched values describe the destination: refetched when it
  // changes (or on request), cleared when it changes with 'skip'. A
  // failed fetch clears them only for a new destination; a failed
  // refresh of the same one keeps what was fetched before.
  const openGraph = input.openGraph ?? 'auto';
  const destinationChanged = merged.destination !== old.destination;
  let og: Readonly<OgData> | null = null;
  if (openGraph === 'refresh' || (openGraph === 'auto' && destinationChanged)) {
    const fetched = await fetchOpenGraph(merged.destination);
    if (fetched.failure === null || destinationChanged) {
      og = fetched.og;
    }
  } else if (destinationChanged) {
    og = EMPTY_OG;
  }
  if (destinationChanged) {
    // the old check says nothing about the new destination
    merged.health_status = null;
    merged.health_http_status = null;
    merged.health_checked_at = null;
  }
  if (og !== null) {
    merged.og_title = og.title;
    merged.og_description = og.description;
    merged.og_image = og.image;
    merged.og_site_name = og.siteName;
  }

  // toLink builds both objects with the same key order and sorted tags,
  // so equal JSON means an equal link; merged still has the old
  // updated_at.
  const before = toLink(old);
  if (JSON.stringify(toLink(merged)) === JSON.stringify(before)) {
    return before;
  }

  // every change gets a new updated_at, even within one millisecond;
  // the change_log row and any new tag carry the same stamp
  merged.updated_at = nextStamp(ctx.now, old.updated_at);
  servableLinkRecord(merged);
  const after = toLink(merged);
  const at = merged.updated_at;

  const db = ctx.env.DB;
  const writeId = crypto.randomUUID();
  const statements = [
    changeLogStatement(db, {
      id: writeId,
      linkId: id,
      actor: ctx.actor,
      action: 'update',
      before,
      after,
      at,
      guardUpdatedAt: old.updated_at,
      batchId: options.batchId,
    }),
    db
      .prepare(
        `UPDATE link SET domain_id = ?, slug = ?, destination = ?, title = ?, status = ?,
           utm_source = ?, utm_medium = ?, utm_campaign = ?, utm_term = ?, utm_content = ?,
           starts_at = ?, expires_at = ?, expired_destination = ?,
           og_title = ?, og_description = ?, og_image = ?, og_site_name = ?,
           og_title_override = ?, og_description_override = ?, og_image_override = ?,
           og_site_name_override = ?, og_passthrough = ?,
           health_status = ?, health_http_status = ?, health_checked_at = ?, updated_at = ?
         WHERE id = ? AND EXISTS (SELECT 1 FROM change_log WHERE id = ?)`,
      )
      .bind(
        merged.domain_id,
        merged.slug,
        merged.destination,
        merged.title,
        merged.status,
        merged.utm_source,
        merged.utm_medium,
        merged.utm_campaign,
        merged.utm_term,
        merged.utm_content,
        merged.starts_at,
        merged.expires_at,
        merged.expired_destination,
        merged.og_title,
        merged.og_description,
        merged.og_image,
        merged.og_site_name,
        merged.og_title_override,
        merged.og_description_override,
        merged.og_image_override,
        merged.og_site_name_override,
        merged.og_passthrough,
        merged.health_status,
        merged.health_http_status,
        merged.health_checked_at,
        merged.updated_at,
        id,
        writeId,
      ),
  ];
  if (input.tags !== undefined) {
    statements.push(
      db
        .prepare(
          `DELETE FROM link_tag WHERE link_id = ?
             AND EXISTS (SELECT 1 FROM change_log WHERE id = ?)`,
        )
        .bind(id, writeId),
      ...tagStatements(db, ctx.accountId, id, merged.tags, at, writeId),
    );
  }
  let logged;
  try {
    [logged] = await db.batch(statements);
  } catch (err) {
    rethrowAs(err, [
      {
        kind: 'UNIQUE',
        target: 'link.domain_id, link.slug',
        failure: () => slugTakenFailure(merged.slug, merged.hostname),
      },
      // the target domain was deleted after the lookup
      { kind: 'FOREIGN KEY', failure: unknownDomain },
    ]);
  }
  if (logged!.meta.changes === 0) {
    // edited or deleted since the read above: no change_log row, so the
    // statements guarded on it wrote nothing either
    throw conflictFailure();
  }

  await syncLinkKv(ctx.env, merged.hostname, merged.slug, merged);
  const keys = [{ hostname: merged.hostname, slug: merged.slug }];
  if (moved) {
    // the old short URL stops redirecting now, not at the TTL
    await removeLinkKv(ctx.env, old.hostname, old.slug, id);
    keys.push({ hostname: old.hostname, slug: old.slug });
  }
  scheduleLinkReconcile(ctx, id, keys);
  return after;
}

// Deletes a link with its change_log row (before = the last state) in
// one batch: the change_log row first, guarded by the updated_at read
// here, then the delete, guarded on that row. link_tag rows go by
// cascade; the change_log row stays (it has no foreign key).
export async function deleteLink(ctx: ServiceContext, id: string): Promise<void> {
  const row = await findAccountLink(ctx, id);
  if (row === null) {
    throw linkNotFound();
  }
  const db = ctx.env.DB;
  const writeId = crypto.randomUUID();
  const [logged] = await db.batch([
    changeLogStatement(db, {
      id: writeId,
      linkId: id,
      actor: ctx.actor,
      action: 'delete',
      before: toLink(row),
      after: null,
      at: nextStamp(ctx.now, row.updated_at),
      guardUpdatedAt: row.updated_at,
    }),
    db
      .prepare('DELETE FROM link WHERE id = ? AND EXISTS (SELECT 1 FROM change_log WHERE id = ?)')
      .bind(id, writeId),
  ]);
  if (logged!.meta.changes === 0) {
    throw conflictFailure();
  }
  await removeLinkKv(ctx.env, row.hostname, row.slug, id);
  scheduleLinkReconcile(ctx, id, [{ hostname: row.hostname, slug: row.slug }]);
}
