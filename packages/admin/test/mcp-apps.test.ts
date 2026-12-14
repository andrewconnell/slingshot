import * as extApps from '@modelcontextprotocol/ext-apps/server';
import { describe, expect, it } from 'vitest';
import {
  appToolMeta,
  RESOURCE_MIME_TYPE,
  RESOURCE_URI_META_KEY,
  VIEWS,
  viewHtml,
  viewUri,
} from '../src/mcp/apps/views';
import { newAccount } from './helpers/api';
import { listResources, listTools, mcpPost, readResource } from './helpers/mcp';

const NOT_FOUND_URI = 'ui://slingshot/not-found.html';
const STATS_URI = 'ui://slingshot/stats.html';
const BULK_DIFF_URI = 'ui://slingshot/bulk-diff.html';
const EDITOR_URI = 'ui://slingshot/link-editor.html';

describe('MCP Apps views', () => {
  it('uses the MIME type and _meta key of the MCP Apps extension', () => {
    expect(RESOURCE_MIME_TYPE).toBe(extApps.RESOURCE_MIME_TYPE);
    expect(RESOURCE_URI_META_KEY).toBe(extApps.RESOURCE_URI_META_KEY);
  });

  it('names each view ui://slingshot/<view>.html', () => {
    expect(viewUri('not-found')).toBe(NOT_FOUND_URI);
  });

  it('describes the not-found view', () => {
    expect(VIEWS['not-found']).toEqual({
      title: 'Not-found report',
      description: 'Paths that answered not found, with a button to create a link for a path.',
    });
  });

  it('describes the stats view', () => {
    expect(viewUri('stats')).toBe(STATS_URI);
    expect(VIEWS.stats).toEqual({
      title: 'Click statistics',
      description:
        'Clicks per day with the short.io cutover marked, and top countries, referrers, browsers, systems and devices.',
    });
  });

  it('links a tool to its view in both _meta forms', () => {
    expect(appToolMeta('not-found')).toEqual({
      ui: { resourceUri: NOT_FOUND_URI },
      'ui/resourceUri': NOT_FOUND_URI,
    });
  });

  it('sets the visibility when given', () => {
    const meta = appToolMeta('not-found', ['app']) as { ui: { visibility: string[] } };
    expect(meta.ui.visibility).toEqual(['app']);
  });

  it('refuses a view that was not built', () => {
    expect(() => viewHtml('not-found', {})).toThrow(
      'The not-found view was not built. Run npm run apps:build.',
    );
  });

  it('lists every view as a resource', async () => {
    const { token } = await newAccount();
    const resources = await listResources(token);
    expect(resources.map((r) => r.uri).sort()).toEqual(
      Object.keys(VIEWS)
        .map((view) => `ui://slingshot/${view}.html`)
        .sort(),
    );
    const notFound = resources.find((r) => r.uri === NOT_FOUND_URI);
    expect(notFound).toMatchObject({
      name: 'slingshot-not-found',
      title: 'Not-found report',
      description: 'Paths that answered not found, with a button to create a link for a path.',
      mimeType: 'text/html;profile=mcp-app',
    });
    // no csp: the spec's restrictive default is all the views need
    expect(notFound?._meta).toEqual({ ui: { prefersBorder: true } });
  });

  it('reads the not-found view as one self-contained HTML document', async () => {
    const { token } = await newAccount();
    const contents = await readResource(token, NOT_FOUND_URI);
    expect(contents).toHaveLength(1);
    const [content] = contents;
    expect(content?.uri).toBe(NOT_FOUND_URI);
    expect(content?.mimeType).toBe('text/html;profile=mcp-app');
    expect(content?._meta).toEqual({ ui: { prefersBorder: true } });
    expect(content?.text?.startsWith('<!doctype html>')).toBe(true);
    expect(content?.text).toBe(viewHtml('not-found'));
    expect(content?.text).not.toMatch(/(src|href)\s*=\s*["']?https?:/i);
  });

  it('links not_found_report to the not-found view', async () => {
    const { token } = await newAccount();
    const tools = await listTools(token);
    const tool = tools.find((t) => t.name === 'not_found_report');
    expect(tool?._meta?.ui?.resourceUri).toBe(NOT_FOUND_URI);
    expect(tool?._meta?.['ui/resourceUri']).toBe(NOT_FOUND_URI);
    expect(tool?._meta).toEqual(appToolMeta('not-found'));
  });

  it('reads the stats view as one self-contained HTML document', async () => {
    const { token } = await newAccount();
    const resources = await listResources(token);
    expect(resources.find((r) => r.uri === STATS_URI)).toMatchObject({
      name: 'slingshot-stats',
      title: 'Click statistics',
      mimeType: 'text/html;profile=mcp-app',
      _meta: { ui: { prefersBorder: true } },
    });
    const [content] = await readResource(token, STATS_URI);
    expect(content?.mimeType).toBe('text/html;profile=mcp-app');
    expect(content?.text).toBe(viewHtml('stats'));
    expect(content?.text).not.toMatch(/(src|href)\s*=\s*["']?https?:/i);
  });

  it('links get_stats to the stats view', async () => {
    const { token } = await newAccount();
    const tools = await listTools(token);
    const tool = tools.find((t) => t.name === 'get_stats');
    expect(tool?._meta?.ui?.resourceUri).toBe(STATS_URI);
    expect(tool?._meta).toEqual(appToolMeta('stats'));
  });

  it('describes the bulk diff view', () => {
    expect(viewUri('bulk-diff')).toBe(BULK_DIFF_URI);
    expect(VIEWS['bulk-diff']).toEqual({
      title: 'Bulk change',
      description:
        'Every change, new link and refused row of a dry run, with a Confirm button. Nothing is written before Confirm.',
    });
  });

  it('reads the bulk diff view as one self-contained HTML document', async () => {
    const { token } = await newAccount();
    const resources = await listResources(token);
    expect(resources.find((r) => r.uri === BULK_DIFF_URI)).toMatchObject({
      name: 'slingshot-bulk-diff',
      title: 'Bulk change',
      mimeType: 'text/html;profile=mcp-app',
      _meta: { ui: { prefersBorder: true } },
    });
    const [content] = await readResource(token, BULK_DIFF_URI);
    expect(content?.mimeType).toBe('text/html;profile=mcp-app');
    expect(content?.text).toBe(viewHtml('bulk-diff'));
    expect(content?.text).not.toMatch(/(src|href)\s*=\s*["']?https?:/i);
  });

  it('links bulk_dry_run, csv_dry_run and bulk_confirm to the bulk diff view', async () => {
    const { token } = await newAccount();
    const tools = await listTools(token);
    for (const name of ['bulk_dry_run', 'csv_dry_run', 'bulk_confirm']) {
      const tool = tools.find((t) => t.name === name);
      expect(tool?._meta?.ui?.resourceUri, name).toBe(BULK_DIFF_URI);
      expect(tool?._meta, name).toEqual(appToolMeta('bulk-diff'));
    }
  });

  it('describes the link editor view', () => {
    expect(viewUri('link-editor')).toBe(EDITOR_URI);
    expect(VIEWS['link-editor']).toEqual({
      title: 'Link editor',
      description: 'Create or edit a link, with a preview of its OpenGraph card.',
    });
  });

  it('reads the link editor view as one self-contained HTML document', async () => {
    const { token } = await newAccount();
    const resources = await listResources(token);
    expect(resources.find((r) => r.uri === EDITOR_URI)).toMatchObject({
      name: 'slingshot-link-editor',
      title: 'Link editor',
      mimeType: 'text/html;profile=mcp-app',
      _meta: { ui: { prefersBorder: true } },
    });
    const [content] = await readResource(token, EDITOR_URI);
    expect(content?.mimeType).toBe('text/html;profile=mcp-app');
    expect(content?.text).toBe(viewHtml('link-editor'));
    expect(content?.text).not.toMatch(/(src|href)\s*=\s*["']?https?:/i);
  });

  it('answers a read of an unknown view with an error, then serves the next request', async () => {
    const { token } = await newAccount();
    const res = await mcpPost(token, {
      jsonrpc: '2.0',
      id: 1,
      method: 'resources/read',
      params: { uri: 'ui://slingshot/nope.html' },
    });
    const reply = res.messages.find((m) => m.id === 1);
    expect(reply.result).toBeUndefined();
    expect(typeof reply.error.code).toBe('number');
    const contents = await readResource(token, NOT_FOUND_URI);
    expect(contents[0]?.uri).toBe(NOT_FOUND_URI);
  });

  it('leaves the link tools without a view', async () => {
    const { token } = await newAccount();
    const tools = await listTools(token);
    for (const name of ['get_link', 'create_link', 'update_link']) {
      const tool = tools.find((t) => t.name === name);
      expect(tool?._meta?.ui, name).toBeUndefined();
    }
  });
});
