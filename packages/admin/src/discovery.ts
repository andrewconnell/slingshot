import type { OpenAPIHono } from '@hono/zod-openapi';
import { createApiApp, type ApiEnv } from './api/app';
import { GRANTED_SCOPES } from './auth/scopes';
import { version } from '../../../package.json';

// The root package's version is the product's release unit.
export const PRODUCT_VERSION: string = version;

// The MCP server card for this origin.
export function serverCard(origin: string): object {
  const endpoint = `${origin}/mcp`;
  return {
    serverInfo: { name: 'slingshot', title: 'Slingshot', version: PRODUCT_VERSION },
    description:
      'Manages Slingshot shortlinks. Sign-in is limited to identities on the instance allow-list.',
    endpoint,
    transport: { type: 'streamable-http', endpoint },
    remotes: [{ type: 'streamable-http', url: endpoint }],
    capabilities: { tools: {} },
    authentication: {
      required: true,
      schemes: ['oauth2'],
      protectedResourceMetadata: `${origin}/.well-known/oauth-protected-resource`,
    },
    documentation: 'https://github.com/andrewconnell/slingshot#readme',
  };
}

// The OpenAPI 3.1 document for the admin API. A fresh app per call, so
// component registrations do not accumulate.
export function openApiDocument(origin: string): ReturnType<OpenAPIHono<ApiEnv>['getOpenAPI31Document']> {
  const app = createApiApp();
  app.openAPIRegistry.registerComponent('securitySchemes', 'oauth2', {
    type: 'oauth2',
    flows: {
      authorizationCode: {
        authorizationUrl: `${origin}/authorize`,
        tokenUrl: `${origin}/oauth/token`,
        scopes: { admin: 'Full access to the account' },
      },
    },
  });
  app.openAPIRegistry.registerComponent('securitySchemes', 'apiToken', {
    type: 'http',
    scheme: 'bearer',
    description: 'API token from POST /api/tokens',
  });
  return app.getOpenAPI31Document({
    openapi: '3.1.0',
    info: { title: 'Slingshot admin API', version: PRODUCT_VERSION },
    servers: [{ url: origin }],
    security: [{ oauth2: [...GRANTED_SCOPES] }, { apiToken: [] }],
  });
}
