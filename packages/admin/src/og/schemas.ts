// The z of @hono/zod-openapi (it adds .openapi()), so there is one zod
// copy in the bundle.
import { z } from '@hono/zod-openapi';
import { OgFieldsSchema } from '../links/schemas';
import { HttpUrl } from '../service/schemas';

// GET /og-preview and the preview_open_graph tool: a destination page,
// an image URL, or both.
export const OgPreviewQuery = z
  .object({
    destination: HttpUrl.optional(),
    image: HttpUrl.optional(),
  })
  .openapi('OgPreviewQuery');

export type OgPreviewQueryInput = z.output<typeof OgPreviewQuery>;

export const OgPreviewSchema = z
  .object({
    og: OgFieldsSchema.nullable(),
    failure: z.string().nullable(),
    image: z.object({ url: z.string(), dataUrl: z.string() }).nullable(),
    imageFailure: z.string().nullable(),
  })
  .openapi('OgPreview');

export type OgPreview = z.output<typeof OgPreviewSchema>;
