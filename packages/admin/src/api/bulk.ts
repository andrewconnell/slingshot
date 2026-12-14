import { createRoute, z, type OpenAPIHono } from '@hono/zod-openapi';
import { BulkApplyBody, BulkDryRunBody, BulkPlanSchema, BulkResultSchema } from '../bulk/schemas';
import { applyBulk, dryRunBulk } from '../bulk/service';
import { CsvDryRunBody, CsvExportQuery, CsvPlanSchema } from '../csv/schemas';
import { dryRunCsv, exportCsv } from '../csv/service';
import type { ApiEnv } from './app';
import { serviceContext } from './context';
import { errorResponse } from './errors';

const tags = ['bulk'];

const bulkDryRunRoute = createRoute({
  method: 'post',
  path: '/bulk/dry-run',
  operationId: 'bulkDryRun',
  tags,
  request: {
    body: {
      required: true,
      content: { 'application/json': { schema: BulkDryRunBody } },
    },
  },
  responses: {
    200: {
      description:
        'The stored plan: every change, the unchanged count and every refused link. Nothing is written to the links; confirm the plan by its id and digest before it expires (15 minutes).',
      content: { 'application/json': { schema: BulkPlanSchema } },
    },
    400: errorResponse(
      'The request is not valid: no filter (`filter_required`), more than 100 matching links (`too_many_links`), or an unknown target domain (`unknown_domain`).',
    ),
    401: errorResponse('No valid token.'),
  },
});

const bulkApplyRoute = createRoute({
  method: 'post',
  path: '/bulk/{planId}/apply',
  operationId: 'bulkApply',
  tags,
  request: {
    params: z.object({ planId: z.uuid() }),
    body: {
      required: true,
      content: { 'application/json': { schema: BulkApplyBody } },
    },
  },
  responses: {
    200: {
      description:
        'The plan was confirmed: each change applied, or refused because its link changed (`changed`) or was deleted (`gone`) after the dry run, or with the link write refusal code.',
      content: { 'application/json': { schema: BulkResultSchema } },
    },
    400: errorResponse(
      'The request is not valid, or the digest is not the plan digest (`digest_mismatch`).',
    ),
    401: errorResponse('No valid token.'),
    404: errorResponse('No such bulk plan in this account.'),
    409: errorResponse(
      'The plan was already confirmed (`plan_applied`) or has expired (`plan_expired`).',
    ),
  },
});

const bulkExportRoute = createRoute({
  method: 'get',
  path: '/bulk/export',
  operationId: 'bulkExport',
  tags,
  request: { query: CsvExportQuery },
  responses: {
    200: {
      description:
        'The links the filters match (at most 1000, newest first) as CSV: a UTF-8 byte order mark, a header row, then one row per link. Tags are separated by `|`; `short_url`, `source`, `created_at` and `updated_at` are read-only.',
      content: { 'text/csv': { schema: z.string() } },
    },
    400: errorResponse('More than 1000 links match (`too_many_links`).'),
    401: errorResponse('No valid token.'),
  },
});

const bulkCsvDryRunRoute = createRoute({
  method: 'post',
  path: '/bulk/csv/dry-run',
  operationId: 'bulkCsvDryRun',
  tags,
  request: {
    body: {
      required: true,
      content: { 'application/json': { schema: CsvDryRunBody } },
    },
  },
  responses: {
    200: {
      description:
        'The stored plan of an edited export: every changed field by row, every new link (a row without an id), the unchanged count and every refused row with its reason. Nothing is written to the links; confirm the plan with POST /api/bulk/{planId}/apply and its digest before it expires (15 minutes).',
      content: { 'application/json': { schema: CsvPlanSchema } },
    },
    400: errorResponse(
      'The request is not valid: a CSV syntax or header problem (`invalid_csv`), more than 1000 rows (`too_many_rows`), more than 100 rows that change or create a link (`too_many_changes`), or more than 25 that fetch OpenGraph data (`too_many_fetches`).',
    ),
    401: errorResponse('No valid token.'),
  },
});

// GET /api/bulk/export, POST /api/bulk/dry-run, POST /api/bulk/csv/dry-run
// and POST /api/bulk/{planId}/apply.
export function registerBulkRoutes(app: OpenAPIHono<ApiEnv>): void {
  app.openapi(bulkExportRoute, async (c) => {
    const { csv } = await exportCsv(serviceContext(c), c.req.valid('query'));
    return c.body(csv, 200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="slingshot-links.csv"',
      'Cache-Control': 'no-store',
    });
  });
  app.openapi(bulkDryRunRoute, async (c) => {
    const plan = await dryRunBulk(serviceContext(c), c.req.valid('json'));
    c.header('Cache-Control', 'no-store');
    return c.json(plan, 200);
  });
  app.openapi(bulkCsvDryRunRoute, async (c) => {
    const plan = await dryRunCsv(serviceContext(c), c.req.valid('json'));
    c.header('Cache-Control', 'no-store');
    return c.json(plan, 200);
  });
  app.openapi(bulkApplyRoute, async (c) => {
    const result = await applyBulk(
      serviceContext(c),
      c.req.valid('param').planId,
      c.req.valid('json').digest,
    );
    c.header('Cache-Control', 'no-store');
    return c.json(result, 200);
  });
}
