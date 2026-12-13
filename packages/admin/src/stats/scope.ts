import { findAccountDomain } from '../domains/service';
import { linkFilterSql } from '../links/read';
import type { ServiceContext } from '../service/context';
import { ApiFailure } from '../service/errors';

// A narrowing of the account's links by domain and tag, as a caller
// names them.
export interface LinkScope {
  domain?: string | undefined;
  tag?: string | undefined;
}

// Checks that the named domain and tag exist in the account, and
// answers the scope with the domain as its stored hostname. An unknown
// domain is `404 not_found` `No such domain.`, an unknown tag `No such
// tag.`; the domain is checked first.
export async function resolveScope(ctx: ServiceContext, scope: LinkScope): Promise<LinkScope> {
  const resolved: LinkScope = {};
  if (scope.domain !== undefined) {
    const domain = await findAccountDomain(ctx, scope.domain);
    if (domain === null) {
      throw new ApiFailure(404, 'not_found', 'No such domain.');
    }
    resolved.domain = domain.hostname;
  }
  if (scope.tag !== undefined) {
    const row = await ctx.env.DB.prepare('SELECT 1 AS found FROM tag WHERE account_id = ? AND name = ?')
      .bind(ctx.accountId, scope.tag)
      .first();
    if (row === null) {
      throw new ApiFailure(404, 'not_found', 'No such tag.');
    }
    resolved.tag = scope.tag;
  }
  return resolved;
}

// The WHERE fragments and bound values (see linkFilterSql) of the
// account's links in a scope, with the resolved scope, after
// resolveScope has checked it.
export async function scopedLinkFilter(
  ctx: ServiceContext,
  scope: LinkScope,
): Promise<{ where: string[]; values: (string | number)[]; scope: LinkScope }> {
  const resolved = await resolveScope(ctx, scope);
  const filter = linkFilterSql(ctx, resolved);
  // linkFilterSql answers null only for a domain that is not a
  // hostname, and resolveScope has returned a stored hostname.
  /* istanbul ignore next -- @preserve */
  if (filter === null) {
    throw new Error('a resolved domain is always a hostname');
  }
  return { ...filter, scope: resolved };
}
