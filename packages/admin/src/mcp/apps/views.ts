// The MCP Apps views (SEP-1865, 2026-01-26): each is one ui:// resource
// whose HTML build-apps.mts generates from apps/<view>/ into the
// gitignored views.gen.ts. A tool opens its view through
// appToolMeta(view) in its _meta.
import type { ToolRegistrar } from '../server';
import { VIEW_HTML } from './views.gen';

export const RESOURCE_MIME_TYPE = 'text/html;profile=mcp-app';
// The flat key is deprecated but still read by older hosts; the
// official registerAppTool writes it next to ui.resourceUri.
export const RESOURCE_URI_META_KEY = 'ui/resourceUri';

export type ViewName = 'not-found' | 'stats' | 'bulk-diff' | 'link-editor';

export const VIEWS: Readonly<Record<ViewName, { title: string; description: string }>> = {
  'not-found': {
    title: 'Not-found report',
    description: 'Paths that answered not found, with a button to create a link for a path.',
  },
  stats: {
    title: 'Click statistics',
    description:
      'Clicks per day with the short.io cutover marked, and top countries, referrers, browsers, systems and devices.',
  },
  'bulk-diff': {
    title: 'Bulk change',
    description:
      'Every change, new link and refused row of a dry run, with a Confirm button. Nothing is written before Confirm.',
  },
  'link-editor': {
    title: 'Link editor',
    description: 'Create or edit a link, with a preview of its OpenGraph card.',
  },
};

export function viewUri(view: ViewName): string {
  return `ui://slingshot/${view}.html`;
}

/** The _meta that links a tool to its view; visibility ['app'] hides the tool from the model. */
export function appToolMeta(
  view: ViewName,
  visibility?: ReadonlyArray<'model' | 'app'>,
): Record<string, unknown> {
  const resourceUri = viewUri(view);
  return {
    ui: { resourceUri, ...(visibility && { visibility: [...visibility] }) },
    [RESOURCE_URI_META_KEY]: resourceUri,
  };
}

export function viewHtml(
  view: ViewName,
  table: Readonly<Record<string, string>> = VIEW_HTML,
): string {
  const doc = table[view];
  if (doc === undefined) {
    throw new Error(`The ${view} view was not built. Run npm run apps:build.`);
  }
  return doc;
}

// No csp in _meta: the spec's restrictive default (no connect-src, only
// inline script and style, data: images) is all the views need.
const UI_META = { ui: { prefersBorder: true } };

// Serves each view as a ui:// resource.
export const registerAppResources: ToolRegistrar = (server) => {
  for (const view of Object.keys(VIEWS) as ViewName[]) {
    const { title, description } = VIEWS[view];
    server.registerResource(
      `slingshot-${view}`,
      viewUri(view),
      { title, description, mimeType: RESOURCE_MIME_TYPE, _meta: UI_META },
      async (uri) => ({
        contents: [
          { uri: uri.href, mimeType: RESOURCE_MIME_TYPE, text: viewHtml(view), _meta: UI_META },
        ],
      }),
    );
  }
};
