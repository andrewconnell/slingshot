import { z } from '@hono/zod-openapi';
import { deleteTag, listTags } from '../../tags/service';
import { TagName } from '../../service/schemas';
import { plural, runTool, toolResult } from '../result';
import type { ToolRegistrar } from '../server';

// list_tags and delete_tag.
export const registerTagTools: ToolRegistrar = (server, ctx) => {
  server.registerTool(
    'list_tags',
    {
      description: 'Lists every tag with the number of links that carry it. Takes no input.',
      inputSchema: z.strictObject({}),
      annotations: { readOnlyHint: true },
    },
    () =>
      runTool('list_tags', async () => {
        const tags = await listTags(ctx);
        return toolResult(`${plural(tags.length, 'tag')}.`, { tags });
      }),
  );

  server.registerTool(
    'delete_tag',
    {
      description:
        'Deletes a tag by name. Refused while any link carries it: remove it from those links first.',
      inputSchema: z.strictObject({ name: TagName }),
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    ({ name }) =>
      runTool('delete_tag', async () => {
        await deleteTag(ctx, name);
        return toolResult(`Deleted tag ${name}.`, { deleted: name });
      }),
  );
};
