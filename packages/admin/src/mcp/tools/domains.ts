import { z } from '@hono/zod-openapi';
import {
  createDomain,
  deleteDomain,
  getDomain,
  listDomains,
  updateDomain,
} from '../../domains/service';
import { CreateDomainBody, UpdateDomainBody } from '../../domains/schemas';
import { plural, runTool, toolResult } from '../result';
import type { ToolRegistrar } from '../server';

const Hostname = z.string().min(1);

// list_domains, get_domain, create_domain, update_domain, delete_domain.
export const registerDomainTools: ToolRegistrar = (server, ctx) => {
  server.registerTool(
    'list_domains',
    {
      description: "Lists the account's shortlink domains, by hostname. Takes no input.",
      inputSchema: z.strictObject({}),
      annotations: { readOnlyHint: true },
    },
    () =>
      runTool('list_domains', async () => {
        const domains = await listDomains(ctx);
        return toolResult(`${plural(domains.length, 'domain')}.`, { domains });
      }),
  );

  server.registerTool(
    'get_domain',
    {
      description: 'Gets one domain by hostname.',
      inputSchema: z.strictObject({ hostname: Hostname }),
      annotations: { readOnlyHint: true },
    },
    ({ hostname }) =>
      runTool('get_domain', async () => {
        const domain = await getDomain(ctx, hostname);
        return toolResult(`Domain ${domain.hostname}.`, { domain });
      }),
  );

  server.registerTool(
    'create_domain',
    {
      description:
        'Adds a shortlink domain. This only records the domain and its settings: attaching the hostname to the redirect Worker is a separate step with the CLI.',
      inputSchema: CreateDomainBody,
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    (input) =>
      runTool('create_domain', async () => {
        const domain = await createDomain(ctx, input);
        return toolResult(
          `Added domain ${domain.hostname}. It serves links only after it is attached to the redirect Worker. Run: slingshot domain attach ${domain.hostname}`,
          { domain },
        );
      }),
  );

  server.registerTool(
    'update_domain',
    {
      description:
        'Changes a domain: its root destination, fallback or default template. Send at least one field; null clears rootDestination and defaultTemplate.',
      inputSchema: UpdateDomainBody.extend({ hostname: Hostname }),
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    ({ hostname, ...change }) =>
      runTool('update_domain', async () => {
        const domain = await updateDomain(ctx, hostname, change);
        return toolResult(`Updated domain ${domain.hostname}.`, { domain });
      }),
  );

  server.registerTool(
    'delete_domain',
    {
      description: 'Deletes a domain and its templates. Refused while the domain still has links.',
      inputSchema: z.strictObject({ hostname: Hostname }),
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    ({ hostname }) =>
      runTool('delete_domain', async () => {
        await deleteDomain(ctx, hostname);
        return toolResult(`Deleted domain ${hostname}.`, { deleted: hostname });
      }),
  );
};
