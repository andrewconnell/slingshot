import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import { getLink, searchLinks } from '../links/read';
import { CreateLinkBody, LinkPageSchema, LinkSchema, SearchQuery } from '../links/schemas';
import { createLink } from '../links/write';
import type { ApiEnv } from './app';
import { serviceContext } from './context';
import { errorResponse } from './errors';

const IdParams = z.object({ id: z.uuid() });

const invalidResponse = errorResponse('The request is not valid.');
const unauthorizedResponse = errorResponse('No valid token.');
const tags = ['links'];

const createLinkRoute = createRoute({
  method: 'post',
  path: '/links',
  operationId: 'createLink',
  tags,
  request: {
    body: {
      required: true,
      content: { 'application/json': { schema: CreateLinkBody } },
    },
  },
  responses: {
    201: {
      description: 'The new link, already written to KV.',
      content: { 'application/json': { schema: LinkSchema } },
    },
    400: invalidResponse,
    401: unauthorizedResponse,
    409: errorResponse(
      'The slug is already a link on the domain (`slug_taken`), or the short.io id ' +
        'is already imported (`shortio_id_taken`).',
    ),
  },
});

const getLinkRoute = createRoute({
  method: 'get',
  path: '/links/{id}',
  operationId: 'getLink',
  tags,
  request: { params: IdParams },
  responses: {
    200: {
      description: 'The link.',
      content: { 'application/json': { schema: LinkSchema } },
    },
    400: invalidResponse,
    401: unauthorizedResponse,
    404: errorResponse('No such link in this account.'),
  },
});

const searchLinksRoute = createRoute({
  method: 'get',
  path: '/links',
  operationId: 'searchLinks',
  tags,
  request: { query: SearchQuery },
  responses: {
    200: {
      description: 'A page of links, newest first, and the cursor of the next page.',
      content: { 'application/json': { schema: LinkPageSchema } },
    },
    400: errorResponse('The request is not valid, or the cursor is (`invalid_cursor`).'),
    401: unauthorizedResponse,
  },
});

// /api/links: shortlinks, addressed by id (slugs repeat across domains).
export function registerLinkRoutes(app: OpenAPIHono<ApiEnv>): void {
  app.openapi(createLinkRoute, async (c) => {
    const link = await createLink(serviceContext(c), c.req.valid('json'));
    c.header('Cache-Control', 'no-store');
    return c.json(link, 201);
  });

  app.openapi(searchLinksRoute, async (c) => {
    const page = await searchLinks(serviceContext(c), c.req.valid('query'));
    c.header('Cache-Control', 'no-store');
    return c.json(page, 200);
  });

  app.openapi(getLinkRoute, async (c) => {
    const link = await getLink(serviceContext(c), c.req.valid('param').id);
    c.header('Cache-Control', 'no-store');
    return c.json(link, 200);
  });
}
