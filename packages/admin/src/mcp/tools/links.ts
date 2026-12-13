import { z } from '@hono/zod-openapi';
import { findLinkByShortUrl, getLink, searchLinks } from '../../links/read';
import {
  CreateLinkBody,
  LINK_FILTER_SHAPE,
  LinkSchema,
  UpdateLinkBody,
  type Link,
} from '../../links/schemas';
import { createLink, deleteLink, updateLink } from '../../links/write';
import { ApiFailure } from '../../service/errors';
import { HttpUrl } from '../../service/schemas';
import { plural, runTool, toolResult } from '../result';
import type { ToolRegistrar } from '../server';

// The Link keys whose value differs between two versions of a link, in
// the schema's key order. updatedAt always moves, so it is not a change.
export function changedFields(before: Link, after: Link): string[] {
  return Object.keys(LinkSchema.shape).filter((key) => {
    const field = key as keyof Link;
    return field !== 'updatedAt' && JSON.stringify(before[field]) !== JSON.stringify(after[field]);
  });
}

const CreateLinkInput = CreateLinkBody.omit({ source: true, shortioId: true, createdAt: true });

const CreateFromTemplateInput = z.strictObject({
  template: z.string().min(1).max(64),
  destination: HttpUrl,
  variables: CreateLinkBody.shape.variables,
  slug: z.string().optional(),
  title: z.string().min(1).max(500).optional(),
});

const GetLinkInput = z.strictObject({
  id: z.uuid().optional(),
  shortUrl: z.string().min(1).max(2048).optional(),
});

const UpdateLinkInput = UpdateLinkBody.extend({ id: z.uuid() });

const DeleteLinkInput = z.strictObject({ id: z.uuid() });

const SearchLinksInput = z.strictObject({
  ...LINK_FILTER_SHAPE,
  limit: z.number().int().min(1).max(200).default(50),
  cursor: z.string().min(1).max(512).optional(),
});

const created = (link: Link) =>
  toolResult(`Created ${link.shortUrl} → ${link.destination}`, { link });

// create_link, create_link_from_template, get_link, update_link,
// delete_link and search_links, all through the link services.
export const registerLinkTools: ToolRegistrar = (server, ctx) => {
  server.registerTool(
    'create_link',
    {
      description:
        'Creates a shortlink to a destination URL. Name a domain, or a template that sets one; omit the slug for a random one. Returns the new link.',
      inputSchema: CreateLinkInput,
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    (args) =>
      runTool('create_link', async () =>
        created(await createLink(ctx, { ...args, source: 'created' })),
      ),
  );

  server.registerTool(
    'create_link_from_template',
    {
      description:
        'Creates a shortlink from a named template, which sets the domain, slug pattern, tags, UTM values and expiry. Pass the template variables its slug pattern needs. Returns the new link.',
      inputSchema: CreateFromTemplateInput,
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    (args) =>
      runTool('create_link_from_template', async () =>
        created(await createLink(ctx, { ...args, openGraph: 'fetch', source: 'created' })),
      ),
  );

  server.registerTool(
    'get_link',
    {
      description:
        'Gets one link, by id or by its short URL such as https://aconn.me/Ab. Pass exactly one of the two. Slugs are case-sensitive.',
      inputSchema: GetLinkInput,
      annotations: { readOnlyHint: true },
    },
    ({ id, shortUrl }) =>
      runTool('get_link', async () => {
        if ((id === undefined) === (shortUrl === undefined)) {
          throw new ApiFailure(400, 'invalid_request', 'Pass exactly one of id or shortUrl.');
        }
        const link =
          id !== undefined ? await getLink(ctx, id) : await findLinkByShortUrl(ctx, shortUrl!);
        return toolResult(`${link.shortUrl} → ${link.destination}`, { link });
      }),
  );

  server.registerTool(
    'update_link',
    {
      description:
        'Changes fields of a link by id. Send only the fields to change: null clears a nullable one, tags replace the list, utm and ogOverrides merge per key. Returns the link and the names of the fields that changed.',
      inputSchema: UpdateLinkInput,
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    ({ id, ...changes }) =>
      runTool('update_link', async () => {
        const before = await getLink(ctx, id);
        const link = await updateLink(ctx, id, changes);
        const changed = changedFields(before, link);
        return toolResult(
          changed.length === 0
            ? `No change to ${link.shortUrl}.`
            : `Updated ${link.shortUrl}: ${changed.join(', ')}`,
          { link, changed },
        );
      }),
  );

  server.registerTool(
    'delete_link',
    {
      description:
        'Deletes a link by id, together with its click history. This cannot be undone.',
      inputSchema: DeleteLinkInput,
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    ({ id }) =>
      runTool('delete_link', async () => {
        const { shortUrl } = await getLink(ctx, id);
        await deleteLink(ctx, id);
        return toolResult(`Deleted ${shortUrl} and its click history.`, {
          deleted: { id, shortUrl },
        });
      }),
  );

  server.registerTool(
    'search_links',
    {
      description:
        'Searches links, newest first. Every filter is optional and they combine. Returns up to limit links (default 50) and a nextCursor to pass back as cursor for the next page.',
      inputSchema: SearchLinksInput,
      annotations: { readOnlyHint: true },
    },
    (args) =>
      runTool('search_links', async () => {
        const { links, nextCursor } = await searchLinks(ctx, args);
        const more = nextCursor === null ? '' : ` More: pass cursor ${nextCursor}.`;
        return toolResult(`${plural(links.length, 'link')}.${more}`, { links, nextCursor });
      }),
  );
};
