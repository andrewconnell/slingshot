// The z of @hono/zod-openapi (it adds .openapi()), so there is one zod
// copy in the bundle.
import { z } from '@hono/zod-openapi';
import { HttpUrl, IsoDateTime, TagList, TagName, UtmPatch, UtmSchema } from '../service/schemas';

export const RedirectStatusSchema = z.union([
  z.literal(301),
  z.literal(302),
  z.literal(307),
  z.literal(308),
]);

export const OgFieldsSchema = z
  .object({
    title: z.string().nullable(),
    description: z.string().nullable(),
    image: z.string().nullable(),
    siteName: z.string().nullable(),
  })
  .openapi('OgFields');

export const LinkSchema = z
  .object({
    id: z.uuid(),
    domain: z.string(),
    slug: z.string(),
    shortUrl: z.string(),
    destination: z.string(),
    title: z.string().nullable(),
    status: RedirectStatusSchema,
    tags: z.array(z.string()),
    utm: UtmSchema,
    startsAt: z.string().nullable(),
    expiresAt: z.string().nullable(),
    expiredDestination: z.string().nullable(),
    og: OgFieldsSchema,
    ogOverrides: OgFieldsSchema,
    ogPassthrough: z.boolean(),
    health: z.object({
      status: z.string().nullable(),
      httpStatus: z.number().int().nullable(),
      checkedAt: z.string().nullable(),
    }),
    source: z.enum(['created', 'shortio-import']),
    shortioId: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi('Link');

export type Link = z.output<typeof LinkSchema>;

// Per-link OpenGraph values that win over the fetched ones in KV.
export const OgOverridesPatch = z.strictObject({
  title: z.string().min(1).max(300).nullable().optional(),
  description: z.string().min(1).max(1000).nullable().optional(),
  image: HttpUrl.nullable().optional(),
  siteName: z.string().min(1).max(200).nullable().optional(),
});

// The slug is checked by the service (isValidSlug), so a bad one is
// 400 invalid_slug rather than invalid_request.
export const CreateLinkBody = z
  .strictObject({
    destination: HttpUrl,
    domain: z.string().max(253).optional(),
    slug: z.string().optional(),
    template: z.string().max(64).nullable().optional(),
    variables: z
      .record(z.string().regex(/^[a-z][a-z0-9_]{0,31}$/), z.string().min(1).max(128))
      .refine((v) => Object.keys(v).length <= 10, 'at most 10 variables')
      .optional(),
    title: z.string().min(1).max(500).nullable().optional(),
    status: RedirectStatusSchema.optional(),
    tags: TagList.optional(),
    utm: UtmPatch.optional(),
    startsAt: IsoDateTime.nullable().optional(),
    expiresAt: IsoDateTime.nullable().optional(),
    expiredDestination: HttpUrl.nullable().optional(),
    ogOverrides: OgOverridesPatch.optional(),
    ogPassthrough: z.boolean().optional(),
    openGraph: z.enum(['fetch', 'skip']).default('fetch'),
    source: z.enum(['created', 'shortio-import']).default('created'),
    shortioId: z.string().min(1).max(64).optional(),
    createdAt: IsoDateTime.optional(),
  })
  .openapi('CreateLinkBody');

export type CreateLinkInput = z.output<typeof CreateLinkBody>;

// A partial change: an absent key keeps the value, null clears a
// nullable one, tags replace the list, and utm and ogOverrides merge
// per key. openGraph has no zod default (the service reads a missing
// one as 'auto'), so `{ openGraph: 'refresh' }` alone still counts as
// a field and `{}` can be refused. The source, short.io id, creation
// date and template are fixed at create.
export const UpdateLinkBody = z
  .strictObject({
    destination: HttpUrl.optional(),
    domain: z.string().max(253).optional(),
    slug: z.string().optional(),
    title: z.string().min(1).max(500).nullable().optional(),
    status: RedirectStatusSchema.optional(),
    tags: TagList.optional(),
    utm: UtmPatch.optional(),
    startsAt: IsoDateTime.nullable().optional(),
    expiresAt: IsoDateTime.nullable().optional(),
    expiredDestination: HttpUrl.nullable().optional(),
    ogOverrides: OgOverridesPatch.optional(),
    ogPassthrough: z.boolean().optional(),
    openGraph: z.enum(['auto', 'refresh', 'skip']).optional().openapi({ default: 'auto' }),
  })
  .openapi('UpdateLinkBody');

export type UpdateLinkInput = z.output<typeof UpdateLinkBody>;

// The link filters, shared by GET /links, the search_links tool and the
// bulk operations. Every one is optional and they combine with AND.
export const LINK_FILTER_SHAPE = {
  q: z.string().min(1).max(200).optional(),
  tag: TagName.optional(),
  domain: z.string().max(253).optional(),
  slug: z.string().min(1).max(200).optional(),
  health: z.string().min(1).max(32).optional(),
  schedule: z.enum(['active', 'scheduled', 'expired']).optional(),
  expiresBefore: IsoDateTime.optional(),
  shortioId: z.string().min(1).max(64).optional(),
};

export const LinkFilter = z.strictObject(LINK_FILTER_SHAPE);

export type LinkFilterInput = z.output<typeof LinkFilter>;

// GET /links: the filters plus keyset paging.
export const SearchQuery = z
  .object({
    ...LINK_FILTER_SHAPE,
    limit: z.coerce.number().int().min(1).max(200).default(50),
    cursor: z.string().min(1).max(512).optional(),
  })
  .openapi('SearchQuery');

export type SearchQueryInput = z.output<typeof SearchQuery>;

export const LinkPageSchema = z
  .object({ links: z.array(LinkSchema), nextCursor: z.string().nullable() })
  .openapi('LinkPage');
