import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import { apiError } from '../http';
import { createApiToken, listApiTokens, revokeApiToken } from '../tokens/store';
import type { ApiEnv } from './app';
import { ErrorSchema } from './errors';

export const TokenSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    createdAt: z.string(),
    lastUsedAt: z.string().nullable(),
    revokedAt: z.string().nullable(),
  })
  .openapi('Token');

export const CreateTokenBodySchema = z
  .object({ name: z.string().trim().min(1).max(100) })
  .openapi('CreateTokenBody');

// The only response that carries the plaintext token.
export const CreatedTokenSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    createdAt: z.string(),
    token: z.string(),
  })
  .openapi('CreatedToken');

const unauthorizedResponse = {
  description: 'No valid token.',
  content: { 'application/json': { schema: ErrorSchema } },
};
const invalidResponse = {
  description: 'The request is not valid.',
  content: { 'application/json': { schema: ErrorSchema } },
};

const createTokenRoute = createRoute({
  method: 'post',
  path: '/tokens',
  request: {
    body: {
      required: true,
      content: { 'application/json': { schema: CreateTokenBodySchema } },
    },
  },
  responses: {
    201: {
      description: 'The new token. This is the only time it is shown.',
      content: { 'application/json': { schema: CreatedTokenSchema } },
    },
    400: invalidResponse,
    401: unauthorizedResponse,
  },
});

const listTokensRoute = createRoute({
  method: 'get',
  path: '/tokens',
  responses: {
    200: {
      description: "The account's API tokens, newest first.",
      content: {
        'application/json': { schema: z.object({ tokens: z.array(TokenSchema) }) },
      },
    },
    400: invalidResponse,
    401: unauthorizedResponse,
  },
});

const revokeTokenRoute = createRoute({
  method: 'delete',
  path: '/tokens/{id}',
  request: { params: z.object({ id: z.uuid() }) },
  responses: {
    204: { description: 'The token is revoked (also when it already was).' },
    400: invalidResponse,
    401: unauthorizedResponse,
    404: {
      description: 'No such token in this account.',
      content: { 'application/json': { schema: ErrorSchema } },
    },
  },
});

// /api/tokens: create, list and revoke the caller's API tokens. A token
// never appears in a list, and every response carrying one is no-store.
export function registerTokenRoutes(app: OpenAPIHono<ApiEnv>): void {
  app.openapi(createTokenRoute, async (c) => {
    const { name } = c.req.valid('json');
    const { token, summary } = await createApiToken(
      c.env.DB,
      c.var.auth.accountId,
      name,
      new Date(),
    );
    c.header('Cache-Control', 'no-store');
    return c.json(
      { id: summary.id, name: summary.name, createdAt: summary.createdAt, token },
      201,
    );
  });

  app.openapi(listTokensRoute, async (c) => {
    const tokens = await listApiTokens(c.env.DB, c.var.auth.accountId);
    c.header('Cache-Control', 'no-store');
    return c.json({ tokens }, 200);
  });

  app.openapi(revokeTokenRoute, async (c) => {
    const { id } = c.req.valid('param');
    if (!(await revokeApiToken(c.env.DB, c.var.auth.accountId, id, new Date()))) {
      return apiError('not_found', 'No such token.', 404);
    }
    return c.body(null, 204);
  });
}
