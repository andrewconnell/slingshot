import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import type { ApiEnv } from './app';
import { ErrorSchema } from './errors';

export const MeSchema = z
  .object({
    accountId: z.string(),
    via: z.enum(['oauth', 'api_token']),
  })
  .openapi('Me');

const meRoute = createRoute({
  method: 'get',
  path: '/me',
  responses: {
    200: {
      description: 'The account the token belongs to, and how it signed in.',
      content: { 'application/json': { schema: MeSchema } },
    },
    401: {
      description: 'No valid token.',
      content: { 'application/json': { schema: ErrorSchema } },
    },
  },
});

// GET /api/me: who the token belongs to. The CLI uses it to check a
// token.
export function registerMeRoutes(app: OpenAPIHono<ApiEnv>): void {
  app.openapi(meRoute, (c) => {
    const { accountId, via } = c.var.auth;
    c.header('Cache-Control', 'no-store');
    return c.json({ accountId, via }, 200);
  });
}
