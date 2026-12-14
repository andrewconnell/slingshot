import { exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { newAccount } from './helpers/api';
import { ORIGIN } from './helpers/oauth';

// The published contract of the REST API resources, read from the
// served /openapi.json, which issues #5 (CLI) and #6 (MCP) build on.

interface Operation {
  operationId?: string;
  responses: Record<string, unknown>;
  requestBody?: { required?: boolean; content: Record<string, unknown> };
}

interface Document {
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, unknown> };
}

const RESOURCE_OPERATIONS: Record<string, Record<string, string>> = {
  '/api/domains': { get: 'listDomains', post: 'createDomain' },
  '/api/domains/{hostname}': { get: 'getDomain', patch: 'updateDomain', delete: 'deleteDomain' },
  '/api/templates': { get: 'listTemplates', post: 'createTemplate' },
  '/api/templates/{name}': { get: 'getTemplate', patch: 'updateTemplate', delete: 'deleteTemplate' },
  '/api/tags': { get: 'listTags' },
  '/api/tags/{name}': { delete: 'deleteTag' },
  '/api/links': { get: 'searchLinks', post: 'createLink' },
  '/api/links/{id}': { get: 'getLink', patch: 'updateLink', delete: 'deleteLink' },
  '/api/links/{id}/history': { put: 'importLinkHistory' },
  '/api/stats': { get: 'getStats' },
  '/api/stats/top-links': { get: 'getTopLinks' },
  '/api/reports/not-found': { get: 'getNotFoundReport' },
  '/api/reports/health': { get: 'getHealthReport' },
  '/api/bulk/dry-run': { post: 'bulkDryRun' },
  '/api/bulk/csv/dry-run': { post: 'bulkCsvDryRun' },
  '/api/bulk/export': { get: 'bulkExport' },
  '/api/bulk/{planId}/apply': { post: 'bulkApply' },
  '/api/og-preview': { get: 'previewOpenGraph' },
};

// #3's paths, left as they are
const ACCOUNT_PATHS = ['/api/me', '/api/tokens', '/api/tokens/{id}'];

const PATH_PARAMS: Record<string, () => string> = {
  hostname: () => 'x.example.net',
  name: () => 'x',
  id: () => crypto.randomUUID(),
  planId: () => crypto.randomUUID(),
};

const UNKNOWN_TOKEN = `slt_${'A'.repeat(43)}`;

async function served(): Promise<Document> {
  const res = await exports.default.fetch(`${ORIGIN}/openapi.json`);
  expect(res.status).toBe(200);
  return (await res.json()) as Document;
}

// Every operation in the document, with its path parameters filled.
function operations(doc: Document): Array<{ method: string; path: string; url: string }> {
  return Object.entries(doc.paths).flatMap(([path, methods]) =>
    Object.keys(methods).map((method) => ({
      method,
      path,
      url: path.replace(/\{(\w+)\}/g, (_match, param: string) => {
        const fill = PATH_PARAMS[param];
        if (fill === undefined) {
          throw new Error(`no test value for path parameter ${param}`);
        }
        return fill();
      }),
    })),
  );
}

describe('OpenAPI resources', () => {
  it('has exactly the resource operations, with their operationIds', async () => {
    const doc = await served();
    expect(Object.keys(doc.paths).sort()).toEqual(
      [...Object.keys(RESOURCE_OPERATIONS), ...ACCOUNT_PATHS].sort(),
    );
    for (const [path, expected] of Object.entries(RESOURCE_OPERATIONS)) {
      const actual = Object.fromEntries(
        Object.entries(doc.paths[path]!).map(([method, op]) => [method, op.operationId]),
      );
      expect(actual, path).toEqual(expected);
    }
  });

  it('lists 400 and 401 on every resource operation, and a required JSON body on writes', async () => {
    const doc = await served();
    for (const [path, methods] of Object.entries(RESOURCE_OPERATIONS)) {
      for (const method of Object.keys(methods)) {
        const op = doc.paths[path]![method]!;
        const label = `${method} ${path}`;
        expect(Object.keys(op.responses), label).toEqual(
          expect.arrayContaining(['400', '401']),
        );
        if (method === 'post' || method === 'patch' || method === 'put') {
          expect(op.requestBody?.required, label).toBe(true);
          expect(Object.keys(op.requestBody!.content), label).toEqual(['application/json']);
        }
      }
    }
  });

  it('names the resource schemas', async () => {
    const doc = await served();
    expect(Object.keys(doc.components.schemas)).toEqual(
      expect.arrayContaining(['Domain', 'Template', 'Tag', 'Link', 'Utm', 'HistoryImport', 'Stats', 'TopLinks', 'NotFoundReport', 'HealthReport', 'BulkPlan', 'BulkResult', 'CsvPlan', 'OgPreview']),
    );
  });
});

describe('authorization on every route', () => {
  it('answers 401 on every operation without a token or with an unknown one', async () => {
    const ops = operations(await served());
    expect(ops).toHaveLength(31);
    for (const { method, path, url } of ops) {
      const label = `${method} ${path}`;
      const write = method === 'post' || method === 'patch' || method === 'put';
      const init = (authorization?: string): RequestInit => {
        const headers: Record<string, string> = {};
        if (authorization !== undefined) {
          headers.Authorization = authorization;
        }
        if (write) {
          headers['Content-Type'] = 'application/json';
        }
        return {
          method: method.toUpperCase(),
          headers,
          body: write ? '{}' : undefined,
        };
      };
      const anonymous = await exports.default.fetch(`${ORIGIN}${url}`, init());
      expect(anonymous.status, label).toBe(401);
      expect(anonymous.headers.get('WWW-Authenticate'), label).not.toBeNull();
      await anonymous.body?.cancel();

      const unknown = await exports.default.fetch(
        `${ORIGIN}${url}`,
        init(`Bearer ${UNKNOWN_TOKEN}`),
      );
      expect(unknown.status, label).toBe(401);
      await unknown.body?.cancel();
    }
  });
});

describe('no-store on resource lists', () => {
  it.each(['/api/domains', '/api/templates', '/api/tags', '/api/links', '/api/stats/top-links', '/api/reports/not-found', '/api/reports/health'])(
    'GET %s answers 200 with Cache-Control no-store',
    async (path) => {
      const { token } = await newAccount();
      const res = await exports.default.fetch(`${ORIGIN}${path}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(res.status).toBe(200);
      expect(res.headers.get('Cache-Control')).toBe('no-store');
      await res.body?.cancel();
    },
  );
});
