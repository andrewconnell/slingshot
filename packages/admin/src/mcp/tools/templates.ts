import { z } from '@hono/zod-openapi';
import {
  CreateTemplateBody,
  TemplateName,
  UpdateTemplateBody,
} from '../../templates/schemas';
import {
  createTemplate,
  deleteTemplate,
  getTemplate,
  listTemplates,
  updateTemplate,
} from '../../templates/service';
import { plural, runTool, toolResult } from '../result';
import type { ToolRegistrar } from '../server';

const Name = z.string().min(1);

// list_templates, get_template, create_template, update_template,
// delete_template.
export const registerTemplateTools: ToolRegistrar = (server, ctx) => {
  server.registerTool(
    'list_templates',
    {
      description: "Lists the account's templates, by name, optionally those of one domain.",
      inputSchema: z.strictObject({ domain: z.string().min(1).optional() }),
      annotations: { readOnlyHint: true },
    },
    (filter) =>
      runTool('list_templates', async () => {
        const templates = await listTemplates(ctx, filter);
        return toolResult(`${plural(templates.length, 'template')}.`, { templates });
      }),
  );

  server.registerTool(
    'get_template',
    {
      description: 'Gets one template by name.',
      inputSchema: z.strictObject({ name: Name }),
      annotations: { readOnlyHint: true },
    },
    ({ name }) =>
      runTool('get_template', async () => {
        const template = await getTemplate(ctx, name);
        return toolResult(`Template ${template.name} on ${template.domain}.`, { template });
      }),
  );

  server.registerTool(
    'create_template',
    {
      description:
        'Creates a template: defaults for new links on one domain. The domain is fixed at creation.',
      inputSchema: CreateTemplateBody,
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    (input) =>
      runTool('create_template', async () => {
        const template = await createTemplate(ctx, input);
        return toolResult(`Created template ${template.name} on ${template.domain}.`, {
          template,
        });
      }),
  );

  server.registerTool(
    'update_template',
    {
      description:
        'Changes a template. name picks the template; newName renames it. Send at least one field to change; null clears slugPattern, defaultExpiry and a utm value, and tags replaces the whole list.',
      inputSchema: UpdateTemplateBody.omit({ name: true }).extend({
        name: Name,
        newName: TemplateName.optional(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    ({ name, newName, ...change }) =>
      runTool('update_template', async () => {
        const template = await updateTemplate(ctx, name, {
          ...change,
          ...(newName !== undefined && { name: newName }),
        });
        return toolResult(`Updated template ${template.name}.`, { template });
      }),
  );

  server.registerTool(
    'delete_template',
    {
      description: 'Deletes a template. Refused while a domain uses it as its default.',
      inputSchema: z.strictObject({ name: Name }),
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    ({ name }) =>
      runTool('delete_template', async () => {
        await deleteTemplate(ctx, name);
        return toolResult(`Deleted template ${name}.`, { deleted: name });
      }),
  );
};
