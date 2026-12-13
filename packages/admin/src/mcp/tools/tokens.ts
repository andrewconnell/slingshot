import { z } from '@hono/zod-openapi';
import { ApiFailure } from '../../service/errors';
import { createApiToken, listApiTokens, revokeApiToken } from '../../tokens/store';
import { CreateTokenBodySchema } from '../../api/tokens';
import { plural, runTool, toolResult } from '../result';
import type { ToolRegistrar } from '../server';

// list_tokens, create_token, revoke_token. Only create_token's result
// carries a plaintext token, and nothing here logs one.
export const registerTokenTools: ToolRegistrar = (server, ctx) => {
  server.registerTool(
    'list_tokens',
    {
      description:
        "Lists the account's API tokens, newest first. A token's secret is never shown. Takes no input.",
      inputSchema: z.strictObject({}),
      annotations: { readOnlyHint: true },
    },
    () =>
      runTool('list_tokens', async () => {
        const tokens = await listApiTokens(ctx.env.DB, ctx.accountId);
        return toolResult(`${plural(tokens.length, 'API token')}.`, { tokens });
      }),
  );

  server.registerTool(
    'create_token',
    {
      description:
        'Creates an API token. The result carries the plaintext token, returned this once, and it becomes part of the conversation. Tell the user to copy it now.',
      inputSchema: z.strictObject(CreateTokenBodySchema.shape),
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    ({ name }) =>
      runTool('create_token', async () => {
        const { token, summary } = await createApiToken(ctx.env.DB, ctx.accountId, name, ctx.now);
        return toolResult(`Created API token ${summary.name}. Copy it now: it is not shown again.`, {
          token: { id: summary.id, name: summary.name, createdAt: summary.createdAt, token },
        });
      }),
  );

  server.registerTool(
    'revoke_token',
    {
      description:
        'Revokes an API token by id. Revoking one that is already revoked succeeds. Revoking the token you are signed in with ends this session.',
      inputSchema: z.strictObject({ id: z.uuid() }),
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    ({ id }) =>
      runTool('revoke_token', async () => {
        if (!(await revokeApiToken(ctx.env.DB, ctx.accountId, id, ctx.now))) {
          throw new ApiFailure(404, 'not_found', 'No such token.');
        }
        return toolResult(`Revoked API token ${id}.`, { revoked: id });
      }),
  );
};
