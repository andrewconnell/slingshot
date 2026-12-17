import type { OAuthProvider } from '@cloudflare/workers-oauth-provider';
import { adminOrigin } from './config';
import { runScheduled } from './jobs/scheduled';
import { buildProvider } from './provider';

// One provider per origin, built on first use in this isolate.
const providers = new Map<string, OAuthProvider<Env>>();

// The admin hostname comes from configuration, never from the request,
// so a Host header cannot pick the issuer or the token audience.
export default {
  fetch(request, env, ctx): Promise<Response> | Response {
    let origin: string;
    try {
      origin = adminOrigin(env);
    } catch {
      // any error fails closed: a ConfigError for a bad hostname, or a
      // TypeError when the setting is unset
      console.error('admin hostname not configured');
      return new Response(
        'The admin Worker is not configured. Set CLOUDFLARE_WORKER_ADMIN_HOSTNAME.',
        { status: 500 },
      );
    }
    // scheme and host: http://<admin host> is not the admin origin
    if (new URL(request.url).origin !== origin) {
      return new Response('Misdirected Request', { status: 421 });
    }
    let provider = providers.get(origin);
    if (provider === undefined) {
      provider = buildProvider(origin);
      providers.set(origin, provider);
    }
    return provider.fetch(request, env, ctx);
  },
  // A cron has no request, so there is no hostname to check.
  async scheduled(controller, env): Promise<void> {
    await runScheduled(controller.cron, env, new Date(controller.scheduledTime));
  },
} satisfies ExportedHandler<Env>;
