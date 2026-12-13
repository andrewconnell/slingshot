import { createMcpHandler } from 'agents/mcp/server';
import { parseAuthProps } from '../auth/props';
import { adminOrigin } from '../config';
import { unauthorized } from '../http';
import { serviceContextOf } from '../service/context';
import { errorName } from './result';
import { createSlingshotServer } from './server';

// The MCP transport's error hook: the error name only, never its
// message, which may carry request content.
export function logTransportError(err: unknown): void {
  console.error('mcp transport error', { error: errorName(err) });
}

// Serves /mcp behind guardApi: a fresh MCP server per request (no
// Durable Object, no session), bound to the caller's service context.
// The OAuth provider already adds CORS, and src/index.ts already
// refuses any host but the admin origin; the library keeps its default
// Origin check, so a browser page on another site gets 403.
export const mcpHandler = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const props = parseAuthProps(ctx.props);
    if (props === null) {
      return unauthorized(adminOrigin(env));
    }
    const svc = serviceContextOf(env, props, ctx.waitUntil.bind(ctx));
    const handler = createMcpHandler(() => createSlingshotServer(svc), {
      route: '/mcp',
      corsOptions: false,
      authContext: { props },
      onerror: logTransportError,
    });
    const res = await handler(request, env, ctx);
    // a copy, so the headers are mutable; the body stays a stream
    const copy = new Response(res.body, res);
    // a create_token result carries a plaintext token
    copy.headers.set('Cache-Control', 'no-store');
    return copy;
  },
};
