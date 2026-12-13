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
import { listResources, listTools, readResource } from './helpers/mcp';

const NOT_FOUND_URI = 'ui://slingshot/not-found.html';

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
      _meta: { ui: { prefersBorder: true } },
    });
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
