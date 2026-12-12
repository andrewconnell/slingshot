import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import { getLink, searchLinks } from '../links/read';
import {
  CreateLinkBody,
  LinkPageSchema,
  LinkSchema,
  SearchQuery,
  UpdateLinkBody,
} from '../links/schemas';
import { createLink, deleteLink, updateLink } from '../links/write';
import type { ApiEnv } from './app';
import { serviceContext } from './context';
import { errorResponse } from './errors';

const IdParams = z.object({ id: z.uuid() });

const invalidResponse = errorResponse('The request is not valid.');
const unauthorizedResponse = errorResponse('No valid token.');
const notFoundResponse = errorResponse('No such link in this account.');
const conflictResponse = errorResponse(
  'The link changed since it was read (`conflict`); fetch it and try again.',
);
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
    404: notFoundResponse,
  },
});

const updateLinkRoute = createRoute({
  method: 'patch',
  path: '/links/{id}',
  operationId: 'updateLink',
  tags,
  request: {
    params: IdParams,
    body: {
      required: true,
      content: { 'application/json': { schema: UpdateLinkBody } },
    },
  },
  responses: {
    200: {
      description: 'The changed link, already written to KV (unchanged when nothing differed).',
      content: { 'application/json': { schema: LinkSchema } },
    },
    400: invalidResponse,
    401: unauthorizedResponse,
    404: notFoundResponse,
    409: errorResponse(
      'The slug is already a link on the domain (`slug_taken`), or the link changed ' +
        'since it was read (`conflict`).',
    ),
  },
});

const deleteLinkRoute = createRoute({
  method: 'delete',
  path: '/links/{id}',
  operationId: 'deleteLink',
  tags,
  request: { params: IdParams },
  responses: {
    204: {
      description:
        'Deleted with its click history, imported short.io history included, ' +
        'and removed from KV.',
    },
    400: invalidResponse,
    401: unauthorizedResponse,
    404: notFoundResponse,
    409: conflictResponse,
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

  app.openapi(updateLinkRoute, async (c) => {
    const link = await updateLink(serviceContext(c), c.req.valid('param').id, c.req.valid('json'));
    c.header('Cache-Control', 'no-store');
    return c.json(link, 200);
  });

  app.openapi(deleteLinkRoute, async (c) => {
    await deleteLink(serviceContext(c), c.req.valid('param').id);
    c.header('Cache-Control', 'no-store');
    return c.body(null, 204);
  });
}
