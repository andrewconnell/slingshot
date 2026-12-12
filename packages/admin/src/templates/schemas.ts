import { isValidSlugPattern, parseIsoDuration } from '@andrewconnell/slingshot-core';
// The z of @hono/zod-openapi (it adds .openapi()), so there is one zod
// copy in the bundle.
import { z } from '@hono/zod-openapi';
import { UtmSchema } from '../service/schemas';

export const TEMPLATE_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;

export const TemplateName = z.string().refine((v) => TEMPLATE_NAME.test(v), {
  message: 'name must be 1-64 lowercase letters, digits or hyphens, not starting with a hyphen',
});

export const SlugPattern = z.string().refine((v) => isValidSlugPattern(v), {
  message: 'slugPattern must be a slug that may contain {variables}, such as {stem}-li',
});

// A zero duration (P0D, PT0M) would expire a link as it is created.
export const DefaultExpiry = z.string().refine(
  (v) => {
    const d = parseIsoDuration(v);
    return d !== null && Object.values(d).some((part) => part > 0);
  },
  { message: 'defaultExpiry must be a non-zero ISO 8601 duration such as P30D' },
);

export const TemplateSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    domain: z.string(),
    tags: z.array(z.string()),
    utm: UtmSchema,
    slugPattern: z.string().nullable(),
    defaultExpiry: z.string().nullable(),
    ogPassthrough: z.boolean(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi('Template');

export type Template = z.output<typeof TemplateSchema>;
