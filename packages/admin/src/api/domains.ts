import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import {
  createDomain,
  deleteDomain,
  getDomain,
  listDomains,
  updateDomain,
} from '../domains/service';
import { DomainSchema, FallbackSchema } from '../domains/schemas';
import { HttpUrl } from '../service/schemas';
import type { ApiEnv } from './app';
import { serviceContext } from './context';
import { ErrorSchema } from './errors';

const CreateDomainBodySchema = z
  .strictObject({
    hostname: z.string().min(1),
    rootDestination: HttpUrl.nullable().optional(),
    fallback: FallbackSchema.optional(),
  })
  .openapi('CreateDomainBody');

// At least one key is required; the service refuses an empty change.
const UpdateDomainBodySchema = z
  .strictObject({
    rootDestination: HttpUrl.nullable().optional(),
    fallback: FallbackSchema.optional(),
    defaultTemplate: z.string().min(1).nullable().optional(),
  })
  .openapi('UpdateDomainBody');

const HostnameParams = z.object({ hostname: z.string().min(1) });

function errorResponse(description: string) {
  return { description, content: { 'application/json': { schema: ErrorSchema } } };
}

const invalidResponse = errorResponse('The request is not valid.');
const unauthorizedResponse = errorResponse('No valid token.');
const notFoundResponse = errorResponse('No such domain in this account.');
const tags = ['domains'];

const listDomainsRoute = createRoute({
  method: 'get',
  path: '/domains',
  operationId: 'listDomains',
  tags,
  responses: {
    200: {
      description: "The account's domains, by hostname.",
      content: { 'application/json': { schema: z.object({ domains: z.array(DomainSchema) }) } },
    },
    400: invalidResponse,
    401: unauthorizedResponse,
  },
});

const createDomainRoute = createRoute({
  method: 'post',
  path: '/domains',
  operationId: 'createDomain',
  tags,
  request: {
    body: {
      required: true,
      content: { 'application/json': { schema: CreateDomainBodySchema } },
    },
  },
  responses: {
    201: {
      description: 'The new domain.',
      content: { 'application/json': { schema: DomainSchema } },
    },
    400: invalidResponse,
    401: unauthorizedResponse,
    409: errorResponse('The hostname is already a domain (`domain_exists`).'),
  },
});

const getDomainRoute = createRoute({
  method: 'get',
  path: '/domains/{hostname}',
  operationId: 'getDomain',
  tags,
  request: { params: HostnameParams },
  responses: {
    200: {
      description: 'The domain.',
      content: { 'application/json': { schema: DomainSchema } },
    },
    400: invalidResponse,
    401: unauthorizedResponse,
    404: notFoundResponse,
  },
});

const updateDomainRoute = createRoute({
  method: 'patch',
  path: '/domains/{hostname}',
  operationId: 'updateDomain',
  tags,
  request: {
    params: HostnameParams,
    body: {
      required: true,
      content: { 'application/json': { schema: UpdateDomainBodySchema } },
    },
  },
  responses: {
    200: {
      description: 'The changed domain.',
      content: { 'application/json': { schema: DomainSchema } },
    },
    400: invalidResponse,
    401: unauthorizedResponse,
    404: notFoundResponse,
  },
});

const deleteDomainRoute = createRoute({
  method: 'delete',
  path: '/domains/{hostname}',
  operationId: 'deleteDomain',
  tags,
  request: { params: HostnameParams },
  responses: {
    204: { description: 'The domain is deleted.' },
    400: invalidResponse,
    401: unauthorizedResponse,
    404: notFoundResponse,
    409: errorResponse('The domain still has links (`domain_in_use`).'),
  },
});

// /api/domains: shortlink domains, addressed by hostname. This only
// records the domain and its configuration; attaching the hostname to
// the redirect Worker is the CLI's job.
export function registerDomainRoutes(app: OpenAPIHono<ApiEnv>): void {
  app.openapi(listDomainsRoute, async (c) => {
    const domains = await listDomains(serviceContext(c));
    c.header('Cache-Control', 'no-store');
    return c.json({ domains }, 200);
  });

  app.openapi(createDomainRoute, async (c) => {
    const domain = await createDomain(serviceContext(c), c.req.valid('json'));
    c.header('Cache-Control', 'no-store');
    return c.json(domain, 201);
  });

  app.openapi(getDomainRoute, async (c) => {
    const domain = await getDomain(serviceContext(c), c.req.valid('param').hostname);
    c.header('Cache-Control', 'no-store');
    return c.json(domain, 200);
  });

  app.openapi(updateDomainRoute, async (c) => {
    const domain = await updateDomain(
      serviceContext(c),
      c.req.valid('param').hostname,
      c.req.valid('json'),
    );
    c.header('Cache-Control', 'no-store');
    return c.json(domain, 200);
  });

  app.openapi(deleteDomainRoute, async (c) => {
    await deleteDomain(serviceContext(c), c.req.valid('param').hostname);
    c.header('Cache-Control', 'no-store');
    return c.body(null, 204);
  });
}
