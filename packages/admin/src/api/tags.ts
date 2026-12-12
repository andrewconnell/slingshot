import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import { TagName } from '../service/schemas';
import { deleteTag, listTags, TagSchema } from '../tags/service';
import type { ApiEnv } from './app';
import { serviceContext } from './context';
import { errorResponse } from './errors';

const NameParams = z.object({ name: TagName });
const tags = ['tags'];

const listTagsRoute = createRoute({
  method: 'get',
  path: '/tags',
  operationId: 'listTags',
  tags,
  responses: {
    200: {
      description: "The account's tags with their link counts, by name.",
      content: { 'application/json': { schema: z.object({ tags: z.array(TagSchema) }) } },
    },
    400: errorResponse('The request is not valid.'),
    401: errorResponse('No valid token.'),
  },
});

const deleteTagRoute = createRoute({
  method: 'delete',
  path: '/tags/{name}',
  operationId: 'deleteTag',
  tags,
  request: { params: NameParams },
  responses: {
    204: { description: 'The tag is deleted.' },
    400: errorResponse('The request is not valid.'),
    401: errorResponse('No valid token.'),
    404: errorResponse('No such tag in this account.'),
    409: errorResponse('A link still has the tag (`tag_in_use`).'),
  },
});

// /api/tags: the account's tags. Tags appear when a link is tagged;
// only an unused tag can be deleted.
export function registerTagRoutes(app: OpenAPIHono<ApiEnv>): void {
  app.openapi(listTagsRoute, async (c) => {
    const list = await listTags(serviceContext(c));
    c.header('Cache-Control', 'no-store');
    return c.json({ tags: list }, 200);
  });

  app.openapi(deleteTagRoute, async (c) => {
    await deleteTag(serviceContext(c), c.req.valid('param').name);
    c.header('Cache-Control', 'no-store');
    return c.body(null, 204);
  });
}
