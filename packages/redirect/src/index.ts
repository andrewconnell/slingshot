import {
  API_CATALOG_CONTENT_TYPE,
  apiCatalog,
  isHostname,
  parsePath,
} from '@andrewconnell/slingshot-core';
import { json, methodNotAllowed, notFound } from './responses';

function wellKnown(url: URL, env: Env): Response {
  const parsed = parsePath(url.pathname);
  if (
    parsed.kind === 'well-known' &&
    parsed.name === 'api-catalog' &&
    isHostname(env.CLOUDFLARE_WORKER_ADMIN_HOSTNAME)
  ) {
    return json(apiCatalog(env.CLOUDFLARE_WORKER_ADMIN_HOSTNAME), {
      'content-type': API_CATALOG_CONTENT_TYPE,
      'access-control-allow-origin': '*',
    });
  }
  return notFound();
}

export default {
  fetch(request, env, _ctx): Response {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return methodNotAllowed();
    }
    const url = new URL(request.url);
    if (
      url.pathname === '/.well-known' ||
      url.pathname.startsWith('/.well-known/')
    ) {
      return wellKnown(url, env);
    }
    // Placeholder until the Worker's routes land.
    return new Response('Not Implemented', { status: 501 });
  },
} satisfies ExportedHandler<Env>;
