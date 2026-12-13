import { addIsoDuration, parseIsoDuration } from '@andrewconnell/slingshot-core';
import { findAccountDomain, type DomainFullRow } from '../domains/service';
import type { ServiceContext } from '../service/context';
import { toD1Time } from '../service/d1-errors';
import { ApiFailure } from '../service/errors';
import { parseHostnameInput, UTM_KEYS } from '../service/schemas';
import { findTemplateById, findTemplateByName, type TemplateRow } from '../templates/lookup';
import { templateTags } from '../templates/service';
import type { CreateLinkInput } from './schemas';

// a link carries at most this many tags (TagList)
export const MAX_TAGS = 20;

const unknownTemplate = () => new ApiFailure(400, 'unknown_template', 'No such template.');

export const unknownDomain = () =>
  new ApiFailure(400, 'unknown_domain', 'No such domain in this account.');

// The domain a new link goes on and the template that fills its
// defaults. A named template fixes the domain; otherwise the domain is
// named, and its default template applies unless the request says
// `template: null` or is a short.io import (an imported link keeps the
// behavior it had on short.io; an import that names a template still
// gets it).
export async function resolveTarget(
  ctx: ServiceContext,
  input: CreateLinkInput,
): Promise<{ domain: DomainFullRow; template: TemplateRow | null }> {
  let template: TemplateRow | null = null;
  let hostname = input.domain;
  if (typeof input.template === 'string') {
    template = await findTemplateByName(ctx, input.template);
    if (template === null) {
      throw unknownTemplate();
    }
    if (hostname !== undefined && parseHostnameInput(hostname) !== template.hostname) {
      throw new ApiFailure(
        400,
        'template_domain_mismatch',
        `Template ${template.name} belongs to ${template.hostname}.`,
      );
    }
    hostname = template.hostname;
  }
  if (hostname === undefined) {
    throw new ApiFailure(400, 'domain_required', 'Name a domain or a template.');
  }
  const domain = await findAccountDomain(ctx, hostname);
  if (domain === null) {
    throw unknownDomain();
  }
  if (
    input.template === undefined &&
    input.source !== 'shortio-import' &&
    domain.default_template_id !== null
  ) {
    // a default that vanished meanwhile answers like an unknown name
    template = await findTemplateById(ctx, domain.default_template_id);
    if (template === null) {
      throw unknownTemplate();
    }
  }
  return { domain, template };
}

// The input with the template's defaults filled in. A key whose value
// is not undefined (null included) is explicit and wins, so an
// in-process caller's `{ expiresAt: undefined }` still gets the
// template's expiry; tags are the union, template first.
export function applyTemplate(
  input: CreateLinkInput,
  template: TemplateRow | null,
  now: Date,
): CreateLinkInput {
  if (template === null) {
    return input;
  }
  const utm: NonNullable<CreateLinkInput['utm']> = { ...input.utm };
  for (const key of UTM_KEYS) {
    if (utm[key] === undefined) {
      utm[key] = template[`utm_${key}`];
    }
  }
  const tags = [...new Set([...templateTags(template), ...(input.tags ?? [])])];
  if (tags.length > MAX_TAGS) {
    throw new ApiFailure(
      400,
      'invalid_request',
      `The template tags plus tags exceed ${MAX_TAGS}.`,
    );
  }
  const next: CreateLinkInput = { ...input, tags, utm };
  if (input.ogPassthrough === undefined) {
    next.ogPassthrough = template.og_passthrough === 1;
  }
  const duration =
    template.default_expiry === null ? null : parseIsoDuration(template.default_expiry);
  if (input.expiresAt === undefined && duration !== null) {
    const start = input.startsAt === undefined || input.startsAt === null
      ? now
      : new Date(input.startsAt);
    next.expiresAt = toD1Time(addIsoDuration(start, duration));
  }
  return next;
}
