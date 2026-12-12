import type { ServiceContext } from '../service/context';
import { rethrowAs, toD1Time } from '../service/d1-errors';
import { ApiFailure } from '../service/errors';
import { UTM_KEYS } from '../service/schemas';
import { findAccountDomain } from '../domains/service';
import type { Template } from './schemas';

export interface TemplateRow {
  id: string;
  account_id: string;
  domain_id: string;
  hostname: string;
  name: string;
  default_tags: string | null;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  utm_term: string | null;
  utm_content: string | null;
  slug_pattern: string | null;
  default_expiry: string | null;
  og_passthrough: number;
  created_at: string;
  updated_at: string;
}

type Utm = Template['utm'];

interface TemplateInput {
  tags?: string[];
  utm?: Partial<Utm>;
  slugPattern?: string | null;
  defaultExpiry?: string | null;
  ogPassthrough?: boolean;
}

const TEMPLATE_SQL = `SELECT t.id, t.account_id, t.domain_id, d.hostname, t.name,
  t.default_tags, t.utm_source, t.utm_medium, t.utm_campaign, t.utm_term,
  t.utm_content, t.slug_pattern, t.default_expiry, t.og_passthrough,
  t.created_at, t.updated_at
FROM template t JOIN domain d ON d.id = t.domain_id
WHERE t.account_id = ?`;

const notFound = () => new ApiFailure(404, 'not_found', 'No such template.');

const exists = () =>
  new ApiFailure(409, 'template_exists', 'A template with that name already exists.');

// The tags stored in default_tags: anything but a JSON array of
// strings reads as no tags.
export function templateTags(row: TemplateRow): string[] {
  if (row.default_tags === null) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(row.default_tags);
    return Array.isArray(parsed) && parsed.every((tag) => typeof tag === 'string') ? parsed : [];
  } catch {
    return [];
  }
}

function toTemplate(row: TemplateRow): Template {
  return {
    id: row.id,
    name: row.name,
    domain: row.hostname,
    tags: templateTags(row),
    utm: {
      source: row.utm_source,
      medium: row.utm_medium,
      campaign: row.utm_campaign,
      term: row.utm_term,
      content: row.utm_content,
    },
    slugPattern: row.slug_pattern,
    defaultExpiry: row.default_expiry,
    ogPassthrough: row.og_passthrough === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function findTemplateByName(
  ctx: ServiceContext,
  name: string,
): Promise<TemplateRow | null> {
  return ctx.env.DB.prepare(`${TEMPLATE_SQL} AND t.name = ?`)
    .bind(ctx.accountId, name)
    .first<TemplateRow>();
}

export async function findTemplateById(
  ctx: ServiceContext,
  id: string,
): Promise<TemplateRow | null> {
  return ctx.env.DB.prepare(`${TEMPLATE_SQL} AND t.id = ?`)
    .bind(ctx.accountId, id)
    .first<TemplateRow>();
}

export async function listTemplates(
  ctx: ServiceContext,
  filter: { domain?: string },
): Promise<Template[]> {
  let sql = TEMPLATE_SQL;
  const values: string[] = [ctx.accountId];
  if (filter.domain !== undefined) {
    const domain = await findAccountDomain(ctx, filter.domain);
    if (domain === null) {
      return [];
    }
    sql += ' AND t.domain_id = ?';
    values.push(domain.id);
  }
  const { results } = await ctx.env.DB.prepare(`${sql} ORDER BY t.name`)
    .bind(...values)
    .all<TemplateRow>();
  return results.map(toTemplate);
}

export async function getTemplate(ctx: ServiceContext, name: string): Promise<Template> {
  const row = await findTemplateByName(ctx, name);
  if (row === null) {
    throw notFound();
  }
  return toTemplate(row);
}

export async function createTemplate(
  ctx: ServiceContext,
  input: TemplateInput & { name: string; domain: string },
): Promise<Template> {
  const domain = await findAccountDomain(ctx, input.domain);
  if (domain === null) {
    throw new ApiFailure(400, 'unknown_domain', 'No such domain in this account.');
  }
  const stamp = toD1Time(ctx.now);
  const tags = input.tags ?? [];
  const row: TemplateRow = {
    id: crypto.randomUUID(),
    account_id: ctx.accountId,
    domain_id: domain.id,
    hostname: domain.hostname,
    name: input.name,
    default_tags: tags.length > 0 ? JSON.stringify(tags) : null,
    utm_source: input.utm?.source ?? null,
    utm_medium: input.utm?.medium ?? null,
    utm_campaign: input.utm?.campaign ?? null,
    utm_term: input.utm?.term ?? null,
    utm_content: input.utm?.content ?? null,
    slug_pattern: input.slugPattern ?? null,
    default_expiry: input.defaultExpiry ?? null,
    og_passthrough: input.ogPassthrough === true ? 1 : 0,
    created_at: stamp,
    updated_at: stamp,
  };
  try {
    await ctx.env.DB.batch([
      ctx.env.DB.prepare(
        `INSERT INTO template (id, account_id, domain_id, name, default_tags,
           utm_source, utm_medium, utm_campaign, utm_term, utm_content,
           slug_pattern, default_expiry, og_passthrough, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        row.id,
        row.account_id,
        row.domain_id,
        row.name,
        row.default_tags,
        row.utm_source,
        row.utm_medium,
        row.utm_campaign,
        row.utm_term,
        row.utm_content,
        row.slug_pattern,
        row.default_expiry,
        row.og_passthrough,
        row.created_at,
        row.updated_at,
      ),
    ]);
  } catch (err) {
    rethrowAs(err, [{ kind: 'UNIQUE', target: 'template.name', failure: exists }]);
  }
  return toTemplate(row);
}

export async function updateTemplate(
  ctx: ServiceContext,
  name: string,
  input: TemplateInput & { name?: string },
): Promise<Template> {
  if (Object.values(input).every((value) => value === undefined)) {
    throw new ApiFailure(400, 'invalid_request', 'Send at least one field to change.');
  }
  const current = await findTemplateByName(ctx, name);
  if (current === null) {
    throw notFound();
  }
  const next: TemplateRow = { ...current, updated_at: toD1Time(ctx.now) };
  // only the columns the request names are written
  const columns: Array<keyof TemplateRow> = ['updated_at'];
  if (input.name !== undefined) {
    next.name = input.name;
    columns.push('name');
  }
  if (input.tags !== undefined) {
    next.default_tags = input.tags.length > 0 ? JSON.stringify(input.tags) : null;
    columns.push('default_tags');
  }
  for (const key of UTM_KEYS) {
    const value = input.utm?.[key];
    if (value !== undefined) {
      next[`utm_${key}`] = value;
      columns.push(`utm_${key}`);
    }
  }
  if (input.slugPattern !== undefined) {
    next.slug_pattern = input.slugPattern;
    columns.push('slug_pattern');
  }
  if (input.defaultExpiry !== undefined) {
    next.default_expiry = input.defaultExpiry;
    columns.push('default_expiry');
  }
  if (input.ogPassthrough !== undefined) {
    next.og_passthrough = input.ogPassthrough ? 1 : 0;
    columns.push('og_passthrough');
  }
  let result;
  try {
    [result] = await ctx.env.DB.batch([
      ctx.env.DB.prepare(
        `UPDATE template SET ${columns.map((c) => `${c} = ?`).join(', ')}
         WHERE id = ? AND account_id = ?`,
      ).bind(...columns.map((c) => next[c]), next.id, ctx.accountId),
    ]);
  } catch (err) {
    rethrowAs(err, [{ kind: 'UNIQUE', target: 'template.name', failure: exists }]);
  }
  if (result!.meta.changes === 0) {
    // deleted since the read above
    throw notFound();
  }
  return toTemplate(next);
}

export async function deleteTemplate(ctx: ServiceContext, name: string): Promise<void> {
  const current = await findTemplateByName(ctx, name);
  if (current === null) {
    throw notFound();
  }
  const inUse = () =>
    new ApiFailure(
      409,
      'template_in_use',
      `This template is the default for ${current.hostname}. Unset it first.`,
    );
  const asDefault = await ctx.env.DB.prepare(
    'SELECT 1 AS n FROM domain WHERE default_template_id = ?',
  )
    .bind(current.id)
    .first();
  if (asDefault !== null) {
    throw inUse();
  }
  let result;
  try {
    [result] = await ctx.env.DB.batch([
      ctx.env.DB.prepare('DELETE FROM template WHERE id = ? AND account_id = ?').bind(
        current.id,
        ctx.accountId,
      ),
    ]);
  } catch (err) {
    // made a default after the check above
    rethrowAs(err, [{ kind: 'FOREIGN KEY', failure: inUse }]);
  }
  if (result!.meta.changes === 0) {
    throw notFound();
  }
}
