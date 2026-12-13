import { z } from '@hono/zod-openapi';
import { runTool, toolResult } from '../result';
import type { ToolRegistrar } from '../server';

// whoami: the account and sign-in method of the caller.
export const registerAccountTools: ToolRegistrar = (server, ctx) => {
  server.registerTool(
    'whoami',
    {
      description:
        'Shows which Slingshot account you are signed in to and how: with OAuth or with an API token. Takes no input.',
      inputSchema: z.strictObject({}),
      annotations: { readOnlyHint: true },
    },
    () =>
      runTool('whoami', async () => {
        const oauth = ctx.actor.kind === 'identity';
        return toolResult(
          `Signed in to account ${ctx.accountId} with ${oauth ? 'OAuth' : 'an API token'}.`,
          { accountId: ctx.accountId, via: oauth ? 'oauth' : 'api_token' },
        );
      }),
  );
};
