// The z of @hono/zod-openapi (it adds .openapi()), so there is one zod
// copy in the bundle.
import { z } from '@hono/zod-openapi';
import { HttpUrl } from '../service/schemas';

export const FallbackSchema = z
  .discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('not-found') }),
    z.strictObject({ kind: z.literal('redirect'), url: HttpUrl }),
  ])
  .openapi('Fallback');

export type Fallback = z.output<typeof FallbackSchema>;

export const DomainSchema = z
  .object({
    id: z.uuid(),
    hostname: z.string(),
    rootDestination: z.string().nullable(),
    fallback: FallbackSchema,
    defaultTemplate: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi('Domain');

export type Domain = z.output<typeof DomainSchema>;
