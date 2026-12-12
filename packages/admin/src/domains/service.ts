import { normalizeHostname, type DomainRow } from '@andrewconnell/slingshot-core';
import type { ServiceContext } from '../service/context';
import { rethrowAs, toD1Time } from '../service/d1-errors';
import { ApiFailure } from '../service/errors';
import {
  removeDomainKv,
  scheduleDomainReconcile,
  servableDomainRecord,
  syncDomainKv,
} from '../service/kv-sync';
import { parseHostnameInput } from '../service/schemas';
import { findTemplateByName } from '../templates/lookup';
import type { Domain, Fallback } from './schemas';

// A domain row with everything the API returns. default_template is
// the default template's name, through LEFT JOIN template.
export interface DomainFullRow extends DomainRow {
  account_id: string;
  hostname: string;
  default_template_id: string | null;
  default_template: string | null;
  created_at: string;
  updated_at: string;
}

const DOMAIN_FULL_SQL = `SELECT d.id, d.account_id, d.hostname, d.root_destination,
  d.fallback_kind, d.fallback_url, d.default_template_id,
  t.name AS default_template, d.created_at, d.updated_at
FROM domain d LEFT JOIN template t ON t.id = d.default_template_id
WHERE d.account_id = ?`;

const notFound = () => new ApiFailure(404, 'not_found', 'No such domain.');

const unknownTemplate = () =>
  new ApiFailure(400, 'unknown_template', 'No such template on this domain.');

function toDomain(row: DomainFullRow): Domain {
  return {
    id: row.id,
    hostname: row.hostname,
    rootDestination: row.root_destination,
    fallback:
      row.fallback_kind === 'redirect'
        ? // the table's CHECK keeps fallback_url set for a redirect
          { kind: 'redirect', url: row.fallback_url as string }
        : { kind: 'not-found' },
    defaultTemplate: row.default_template,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// The columns a Fallback is stored in.
function fallbackColumns(fallback: Fallback): Pick<DomainRow, 'fallback_kind' | 'fallback_url'> {
  return fallback.kind === 'redirect'
    ? { fallback_kind: 'redirect', fallback_url: fallback.url }
    : { fallback_kind: 'not-found', fallback_url: null };
}

// A root destination or fallback URL on the domain itself sends the
// redirect Worker back to the domain: a fallback there loops on every
// unknown slug, and a root destination there loops on `/` or chains
// into the domain's own links. The host is read the way the redirect
// Worker reads a request (core's normalizeHostname), as links'
// checkNoLoop does, and a loop answers the same destination_loops.
function checkNotOwnDomain(
  target: string | null,
  hostname: string,
  field: 'rootDestination' | 'fallback url',
): void {
  if (target !== null && normalizeHostname(new URL(target).hostname) === hostname) {
    throw new ApiFailure(400, 'destination_loops', `The ${field} is on this domain itself.`);
  }
}

// The caller's domain by hostname (normalized here), or null when the
// hostname is invalid or the domain belongs to another account.
export async function findAccountDomain(
  ctx: ServiceContext,
  hostname: string,
): Promise<DomainFullRow | null> {
  const normalized = parseHostnameInput(hostname);
  if (normalized === null) {
    return null;
  }
  return ctx.env.DB.prepare(`${DOMAIN_FULL_SQL} AND d.hostname = ?`)
    .bind(ctx.accountId, normalized)
    .first<DomainFullRow>();
}

export async function listDomains(ctx: ServiceContext): Promise<Domain[]> {
  const { results } = await ctx.env.DB.prepare(`${DOMAIN_FULL_SQL} ORDER BY d.hostname`)
    .bind(ctx.accountId)
    .all<DomainFullRow>();
  return results.map(toDomain);
}

export async function getDomain(ctx: ServiceContext, hostname: string): Promise<Domain> {
  const row = await findAccountDomain(ctx, hostname);
  if (row === null) {
    throw notFound();
  }
  return toDomain(row);
}

export async function createDomain(
  ctx: ServiceContext,
  input: { hostname: string; rootDestination?: string | null; fallback?: Fallback },
): Promise<Domain> {
  const hostname = parseHostnameInput(input.hostname);
  if (hostname === null) {
    throw new ApiFailure(
      400,
      'invalid_request',
      'hostname must be a DNS name such as aconn.me',
    );
  }
  if (hostname === ctx.env.CLOUDFLARE_WORKER_ADMIN_HOSTNAME) {
    throw new ApiFailure(
      400,
      'admin_hostname',
      'The admin hostname cannot be a shortlink domain.',
    );
  }
  const stamp = toD1Time(ctx.now);
  const row: DomainFullRow = {
    id: crypto.randomUUID(),
    account_id: ctx.accountId,
    hostname,
    root_destination: input.rootDestination ?? null,
    ...fallbackColumns(input.fallback ?? { kind: 'not-found' }),
    default_template_id: null,
    default_template: null,
    created_at: stamp,
    updated_at: stamp,
  };
  checkNotOwnDomain(row.root_destination, hostname, 'rootDestination');
  checkNotOwnDomain(row.fallback_url, hostname, 'fallback url');
  servableDomainRecord(row);
  try {
    await ctx.env.DB.batch([
      ctx.env.DB.prepare(
        `INSERT INTO domain (id, account_id, hostname, root_destination, fallback_kind,
           fallback_url, default_template_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
      ).bind(
        row.id,
        row.account_id,
        row.hostname,
        row.root_destination,
        row.fallback_kind,
        row.fallback_url,
        row.created_at,
        row.updated_at,
      ),
    ]);
  } catch (err) {
    rethrowAs(err, [
      {
        kind: 'UNIQUE',
        target: 'domain.hostname',
        failure: () => new ApiFailure(409, 'domain_exists', 'That domain already exists.'),
      },
    ]);
  }
  await syncDomainKv(ctx.env, hostname, row);
  return toDomain(row);
}

export async function updateDomain(
  ctx: ServiceContext,
  hostname: string,
  input: { rootDestination?: string | null; fallback?: Fallback; defaultTemplate?: string | null },
): Promise<Domain> {
  if (Object.values(input).every((value) => value === undefined)) {
    throw new ApiFailure(400, 'invalid_request', 'Send at least one field to change.');
  }
  const current = await findAccountDomain(ctx, hostname);
  if (current === null) {
    throw notFound();
  }
  const next: DomainFullRow = { ...current, updated_at: toD1Time(ctx.now) };
  // only the columns the request names are written, so a concurrent
  // change to another field is not undone
  const sets: string[] = [];
  const values: Array<string | null> = [];
  if (input.rootDestination !== undefined) {
    next.root_destination = input.rootDestination;
    checkNotOwnDomain(next.root_destination, current.hostname, 'rootDestination');
    sets.push('root_destination = ?');
    values.push(next.root_destination);
  }
  if (input.fallback !== undefined) {
    Object.assign(next, fallbackColumns(input.fallback));
    checkNotOwnDomain(next.fallback_url, current.hostname, 'fallback url');
    sets.push('fallback_kind = ?', 'fallback_url = ?');
    values.push(next.fallback_kind, next.fallback_url);
  }
  if (input.defaultTemplate === null) {
    next.default_template_id = null;
    next.default_template = null;
  } else if (input.defaultTemplate !== undefined) {
    const template = await findTemplateByName(ctx, input.defaultTemplate);
    if (template === null) {
      throw unknownTemplate();
    }
    if (template.domain_id !== current.id) {
      throw new ApiFailure(
        400,
        'template_domain_mismatch',
        `Template ${template.name} belongs to ${template.hostname}.`,
      );
    }
    next.default_template_id = template.id;
    next.default_template = template.name;
  }
  if (input.defaultTemplate !== undefined) {
    sets.push('default_template_id = ?');
    values.push(next.default_template_id);
  }
  servableDomainRecord(next);
  let result;
  try {
    [result] = await ctx.env.DB.batch([
      ctx.env.DB.prepare(
        `UPDATE domain SET ${[...sets, 'updated_at = ?'].join(', ')}
         WHERE id = ? AND account_id = ?`,
      ).bind(...values, next.updated_at, next.id, ctx.accountId),
    ]);
  } catch (err) {
    // the template was deleted after the lookup above
    rethrowAs(err, [{ kind: 'FOREIGN KEY', failure: unknownTemplate }]);
  }
  if (result!.meta.changes === 0) {
    // deleted since the read above
    throw notFound();
  }
  await syncDomainKv(ctx.env, current.hostname, next);
  scheduleDomainReconcile(ctx, next.id, current.hostname);
  return toDomain(next);
}

export async function deleteDomain(ctx: ServiceContext, hostname: string): Promise<void> {
  const current = await findAccountDomain(ctx, hostname);
  if (current === null) {
    throw notFound();
  }
  const links = await ctx.env.DB.prepare('SELECT count(*) AS n FROM link WHERE domain_id = ?')
    .bind(current.id)
    .first<{ n: number }>();
  const n = links!.n;
  if (n > 0) {
    throw new ApiFailure(
      409,
      'domain_in_use',
      `This domain has ${n} ${n === 1 ? 'link' : 'links'}. Delete or move them first.`,
    );
  }
  try {
    await ctx.env.DB.batch([
      ctx.env.DB.prepare('DELETE FROM domain WHERE id = ? AND account_id = ?').bind(
        current.id,
        ctx.accountId,
      ),
    ]);
  } catch (err) {
    // a link was added after the count above
    rethrowAs(err, [
      {
        kind: 'FOREIGN KEY',
        failure: () =>
          new ApiFailure(
            409,
            'domain_in_use',
            'This domain has links. Delete or move them first.',
          ),
      },
    ]);
  }
  await removeDomainKv(ctx.env, current.hostname, current.id);
  scheduleDomainReconcile(ctx, current.id, current.hostname);
}
