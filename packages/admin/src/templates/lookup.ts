import type { ServiceContext } from '../service/context';

// Template lookups. A leaf module (imports nothing from domains/), so
// both domains/service and templates/service can use it without an
// import cycle.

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

export const TEMPLATE_SQL = `SELECT t.id, t.account_id, t.domain_id, d.hostname, t.name,
  t.default_tags, t.utm_source, t.utm_medium, t.utm_campaign, t.utm_term,
  t.utm_content, t.slug_pattern, t.default_expiry, t.og_passthrough,
  t.created_at, t.updated_at
FROM template t JOIN domain d ON d.id = t.domain_id
WHERE t.account_id = ?`;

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
