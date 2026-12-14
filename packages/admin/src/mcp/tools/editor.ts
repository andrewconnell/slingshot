import { z } from '@hono/zod-openapi';
import { listDomains } from '../../domains/service';
import { getLink } from '../../links/read';
import { previewOpenGraph } from '../../og/preview';
import { OgPreviewQuery } from '../../og/schemas';
import { HttpUrl, parseHostnameInput } from '../../service/schemas';
import { appToolMeta } from '../apps/views';
import { runTool, toolResult } from '../result';
import type { ToolRegistrar } from '../server';

const OpenLinkEditorInput = z.strictObject({
  id: z.uuid().optional(),
  destination: HttpUrl.optional(),
  domain: z.string().min(1).max(253).optional(),
});

const PreviewOpenGraphInput = z.strictObject(OgPreviewQuery.shape);

// open_link_editor, which opens the link editor view, and the app-only
// preview_open_graph, which the view calls for its OpenGraph card.
export const registerEditorTools: ToolRegistrar = (server, ctx) => {
  server.registerTool(
    'open_link_editor',
    {
      description:
        'Opens the link editor: an existing link by id, or a new link with an optional destination and domain. Clients with MCP Apps show a form with an OpenGraph preview; others get the link and the domain list.',
      inputSchema: OpenLinkEditorInput,
      annotations: { readOnlyHint: true },
      _meta: appToolMeta('link-editor'),
    },
    ({ id, destination, domain }) =>
      runTool('open_link_editor', async () => {
        const link = id === undefined ? null : await getLink(ctx, id);
        const domains = (await listDomains(ctx)).map((d) => d.hostname);
        return toolResult(
          link === null ? 'Link editor for a new link.' : `Link editor for ${link.shortUrl}.`,
          {
            link,
            prefill: {
              destination: destination ?? null,
              // a hostname only, normalized; anything else is no prefill
              domain: domain === undefined ? null : parseHostnameInput(domain),
            },
            domains,
          },
        );
      }),
  );

  server.registerTool(
    'preview_open_graph',
    {
      description:
        "Fetches a destination's OpenGraph card, and its image as a data URL (PNG, JPEG, GIF or WebP, at most 512 KiB), for the link editor's preview. Nothing is stored.",
      inputSchema: PreviewOpenGraphInput,
      annotations: { readOnlyHint: true },
      _meta: appToolMeta('link-editor', ['app']),
    },
    (args) =>
      runTool('preview_open_graph', async () => {
        const preview = await previewOpenGraph(args);
        const summary =
          preview.failure === null
            ? `OpenGraph preview: ${preview.og?.title ?? 'no title'}.`
            : `OpenGraph preview failed: ${preview.failure}.`;
        // the image is in the structured content only, not sent twice
        return toolResult(summary, preview, { jsonText: false });
      }),
  );
};
