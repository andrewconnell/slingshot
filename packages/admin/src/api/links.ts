import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import { getLink } from '../links/read';
import { CreateLinkBody, LinkSchema } from '../links/schemas';
import { createLink } from '../links/write';
import type { ApiEnv } from './app';
import { serviceContext } from './context';
import { ErrorSchema } from './errors';

const IdParams = z.object({ id: z.uuid() });

function errorResponse(description: string) {
  return { description, content: { 'application/json': { schema: ErrorSchema } } };
}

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

// /api/links: shortlinks, addressed by id (slugs repeat across domains).
export function registerLinkRoutes(app: OpenAPIHono<ApiEnv>): void {
  app.openapi(createLinkRoute, async (c) => {
    const link = await createLink(serviceContext(c), c.req.valid('json'));
    c.header('Cache-Control', 'no-store');
    return c.json(link, 201);
  });

  app.openapi(getLinkRoute, async (c) => {
    const link = await getLink(serviceContext(c), c.req.valid('param').id);
    c.header('Cache-Control', 'no-store');
    return c.json(link, 200);
  });
}
