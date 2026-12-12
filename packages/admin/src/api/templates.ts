import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import { TagList, UtmPatch } from '../service/schemas';
import {
  DefaultExpiry,
  SlugPattern,
  TemplateName,
  TemplateSchema,
} from '../templates/schemas';
import {
  createTemplate,
  deleteTemplate,
  getTemplate,
  listTemplates,
  updateTemplate,
} from '../templates/service';
import type { ApiEnv } from './app';
import { serviceContext } from './context';
import { ErrorSchema } from './errors';

const CreateTemplateBodySchema = z
  .strictObject({
    name: TemplateName,
    domain: z.string().min(1),
    tags: TagList.optional(),
    utm: UtmPatch.optional(),
    slugPattern: SlugPattern.optional(),
    defaultExpiry: DefaultExpiry.optional(),
    ogPassthrough: z.boolean().optional(),
  })
  .openapi('CreateTemplateBody');

// At least one key is required; the service refuses an empty change.
// null clears slugPattern, defaultExpiry and a utm value; tags replaces.
const UpdateTemplateBodySchema = z
  .strictObject({
    name: TemplateName.optional(),
    tags: TagList.optional(),
    utm: UtmPatch.optional(),
    slugPattern: SlugPattern.nullable().optional(),
    defaultExpiry: DefaultExpiry.nullable().optional(),
    ogPassthrough: z.boolean().optional(),
  })
  .openapi('UpdateTemplateBody');

const NameParams = z.object({ name: z.string().min(1) });
const ListQuery = z.object({ domain: z.string().min(1).optional() });

function errorResponse(description: string) {
  return { description, content: { 'application/json': { schema: ErrorSchema } } };
}

const invalidResponse = errorResponse('The request is not valid.');
const unauthorizedResponse = errorResponse('No valid token.');
const notFoundResponse = errorResponse('No such template in this account.');
const tags = ['templates'];

const listTemplatesRoute = createRoute({
  method: 'get',
  path: '/templates',
  operationId: 'listTemplates',
  tags,
  request: { query: ListQuery },
  responses: {
    200: {
      description: "The account's templates, by name, optionally of one domain.",
      content: {
        'application/json': { schema: z.object({ templates: z.array(TemplateSchema) }) },
      },
    },
    400: invalidResponse,
    401: unauthorizedResponse,
  },
});

const createTemplateRoute = createRoute({
  method: 'post',
  path: '/templates',
  operationId: 'createTemplate',
  tags,
  request: {
    body: {
      required: true,
      content: { 'application/json': { schema: CreateTemplateBodySchema } },
    },
  },
  responses: {
    201: {
      description: 'The new template.',
      content: { 'application/json': { schema: TemplateSchema } },
    },
    400: invalidResponse,
    401: unauthorizedResponse,
    409: errorResponse('The name is taken (`template_exists`).'),
  },
});

const getTemplateRoute = createRoute({
  method: 'get',
  path: '/templates/{name}',
  operationId: 'getTemplate',
  tags,
  request: { params: NameParams },
  responses: {
    200: {
      description: 'The template.',
      content: { 'application/json': { schema: TemplateSchema } },
    },
    400: invalidResponse,
    401: unauthorizedResponse,
    404: notFoundResponse,
  },
});

const updateTemplateRoute = createRoute({
  method: 'patch',
  path: '/templates/{name}',
  operationId: 'updateTemplate',
  tags,
  request: {
    params: NameParams,
    body: {
      required: true,
      content: { 'application/json': { schema: UpdateTemplateBodySchema } },
    },
  },
  responses: {
    200: {
      description: 'The changed template.',
      content: { 'application/json': { schema: TemplateSchema } },
    },
    400: invalidResponse,
    401: unauthorizedResponse,
    404: notFoundResponse,
    409: errorResponse('The new name is taken (`template_exists`).'),
  },
});

const deleteTemplateRoute = createRoute({
  method: 'delete',
  path: '/templates/{name}',
  operationId: 'deleteTemplate',
  tags,
  request: { params: NameParams },
  responses: {
    204: { description: 'The template is deleted.' },
    400: invalidResponse,
    401: unauthorizedResponse,
    404: notFoundResponse,
    409: errorResponse('The template is a domain default (`template_in_use`).'),
  },
});

// /api/templates: link defaults, addressed by name (unique per
// account). A template belongs to one domain, fixed at creation.
export function registerTemplateRoutes(app: OpenAPIHono<ApiEnv>): void {
  app.openapi(listTemplatesRoute, async (c) => {
    const templates = await listTemplates(serviceContext(c), c.req.valid('query'));
    c.header('Cache-Control', 'no-store');
    return c.json({ templates }, 200);
  });

  app.openapi(createTemplateRoute, async (c) => {
    const template = await createTemplate(serviceContext(c), c.req.valid('json'));
    c.header('Cache-Control', 'no-store');
    return c.json(template, 201);
  });

  app.openapi(getTemplateRoute, async (c) => {
    const template = await getTemplate(serviceContext(c), c.req.valid('param').name);
    c.header('Cache-Control', 'no-store');
    return c.json(template, 200);
  });

  app.openapi(updateTemplateRoute, async (c) => {
    const template = await updateTemplate(
      serviceContext(c),
      c.req.valid('param').name,
      c.req.valid('json'),
    );
    c.header('Cache-Control', 'no-store');
    return c.json(template, 200);
  });

  app.openapi(deleteTemplateRoute, async (c) => {
    await deleteTemplate(serviceContext(c), c.req.valid('param').name);
    c.header('Cache-Control', 'no-store');
    return c.body(null, 204);
  });
}
