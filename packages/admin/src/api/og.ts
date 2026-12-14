import { createRoute, type OpenAPIHono } from '@hono/zod-openapi';
import { previewOpenGraph } from '../og/preview';
import { OgPreviewQuery, OgPreviewSchema } from '../og/schemas';
import type { ApiEnv } from './app';
import { errorResponse } from './errors';

const previewOpenGraphRoute = createRoute({
  method: 'get',
  path: '/og-preview',
  operationId: 'previewOpenGraph',
  tags: ['links'],
  request: { query: OgPreviewQuery },
  responses: {
    200: {
      description:
        "A destination's OpenGraph card and its image as a data URL (PNG, JPEG, GIF or WebP, at most 512 KiB), fetched under the OpenGraph fetching policy, for a preview. Name a destination, an image, or both; the image defaults to the card's. Nothing is stored. A failed fetch is a 200 with `failure` or `imageFailure` set.",
      content: { 'application/json': { schema: OgPreviewSchema } },
    },
    400: errorResponse('The request is not valid, or names neither a destination nor an image.'),
    401: errorResponse('No valid token.'),
  },
});

// GET /api/og-preview.
export function registerOgRoutes(app: OpenAPIHono<ApiEnv>): void {
  app.openapi(previewOpenGraphRoute, async (c) => {
    const preview = await previewOpenGraph(c.req.valid('query'));
    c.header('Cache-Control', 'no-store');
    return c.json(preview, 200);
  });
}
