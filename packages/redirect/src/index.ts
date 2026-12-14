import {
  AI_CATALOG_PATHS,
  aiCatalog,
  API_CATALOG_CONTENT_TYPE,
  apiCatalog,
  isHostname,
  parsePath,
} from '@andrewconnell/slingshot-core';
import type {
  BotClass,
  ClickOutcome,
  DomainRecord,
} from '@andrewconnell/slingshot-core';
import { clickEvent, recordEvent } from './events';
import { passthroughPage } from './html';
import { previewData, previewResponse } from './preview';
import { qrResponse } from './qr';
import { mergeQuery, resolveLink } from './resolve';
import {
  json,
  methodNotAllowed,
  notFound,
  redirect,
  serviceUnavailable,
} from './responses';
import { getDomain, getLink, LookupError } from './store';
import { classifyUserAgent } from './ua';
import { forVerification, servedHost } from './verify-host';

function wellKnown(url: URL, env: Env): Response {
  const parsed = parsePath(url.pathname);
  if (
    parsed.kind === 'well-known' &&
    (AI_CATALOG_PATHS as readonly string[]).includes(`/.well-known/${parsed.name}`) &&
    isHostname(env.CLOUDFLARE_WORKER_ADMIN_HOSTNAME)
  ) {
    return json(aiCatalog(env.CLOUDFLARE_WORKER_ADMIN_HOSTNAME), {
      'access-control-allow-origin': '*',
    });
  }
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

/** What a request resolved to; the event is built from it. */
interface Served {
  response: Response;
  /** The matched link, also for a scheduled or expired one. */
  linkId?: string;
  outcome: ClickOutcome;
}

// The domain's fallback: a redirect to its URL, or a plain 404.
function fallbackFor(domain: DomainRecord | null, linkId?: string): Served {
  const response =
    domain?.fallback.kind === 'redirect'
      ? redirect(domain.fallback.url, 302)
      : notFound();
  return { response, linkId, outcome: 'not-found' };
}

async function fallback(
  env: Env,
  ctx: ExecutionContext,
  host: string,
  linkId?: string,
): Promise<Served> {
  return fallbackFor(await getDomain(env, ctx, host), linkId);
}

async function root(
  env: Env,
  ctx: ExecutionContext,
  host: string,
): Promise<Response> {
  const domain = await getDomain(env, ctx, host);
  if (domain?.rootDestination) return redirect(domain.rootDestination, 302);
  return fallbackFor(domain).response;
}

async function link(
  env: Env,
  ctx: ExecutionContext,
  host: string,
  slug: string,
  search: string,
  bot: BotClass,
): Promise<Served> {
  const record = await getLink(env, ctx, host, slug);
  if (!record) return fallback(env, ctx, host);
  const resolution = resolveLink(record, Date.now());
  if (resolution.kind === 'expired') {
    return {
      response: redirect(resolution.url, 302),
      linkId: record.id,
      outcome: 'expired',
    };
  }
  if (resolution.kind === 'unavailable') {
    return fallback(env, ctx, host, record.id);
  }
  const destination = mergeQuery(record.destination, record.utm, search);
  // Only link-preview bots, never search crawlers or humans, and only
  // when the link has a title to show.
  if (bot === 'preview' && record.ogPassthrough && record.og?.title) {
    return {
      response: passthroughPage(destination, {
        ...record.og,
        title: record.og.title,
      }),
      linkId: record.id,
      outcome: 'passthrough',
    };
  }
  return {
    response: redirect(destination, record.status),
    linkId: record.id,
    outcome: 'redirect',
  };
}

// Builds the event for a served request, records it, and returns the
// response.
function served(
  request: Request,
  env: Env,
  host: string,
  path: string,
  result: Served,
  verifying: boolean,
): Response {
  // verification traffic is not a click
  if (!verifying) {
    recordEvent(
      env,
      clickEvent({
        request,
        hostname: host,
        path,
        linkId: result.linkId ?? null,
        outcome: result.outcome,
        ua: classifyUserAgent(request.headers.get('user-agent')),
      }),
    );
  }
  return result.response;
}

// The preview page and QR code of a live link; anything else is a plain
// 404 and writes no event.
async function companion(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  host: string,
  slug: string,
  qr: boolean,
): Promise<Response> {
  const record = await getLink(env, ctx, host, slug);
  if (!record) return notFound();
  const resolution = resolveLink(record, Date.now());
  if (resolution.kind === 'unavailable') return notFound();
  const data = previewData(host, slug, record, resolution);
  return qr
    ? qrResponse(data.shortUrl)
    : previewResponse(data, request.headers.get('accept'));
}

async function dispatch(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  url: URL,
  host: string,
  verifying: boolean,
): Promise<Response> {
  const parsed = parsePath(url.pathname);
  switch (parsed.kind) {
    case 'root':
      return root(env, ctx, host);
    case 'link':
      return served(
        request,
        env,
        host,
        parsed.slug,
        await link(
          env,
          ctx,
          host,
          parsed.slug,
          url.search,
          classifyUserAgent(request.headers.get('user-agent')).bot,
        ),
        verifying,
      );
    case 'preview':
    case 'qr':
      return companion(
        request,
        env,
        ctx,
        host,
        parsed.slug,
        parsed.kind === 'qr',
      );
    default:
      // invalid; a well-known path was answered above
      return served(
        request,
        env,
        host,
        url.pathname.slice(1),
        await fallback(env, ctx, host),
        verifying,
      );
  }
}

async function route(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const url = new URL(request.url);
  if (
    url.pathname === '/.well-known' ||
    url.pathname.startsWith('/.well-known/')
  ) {
    return wellKnown(url, env);
  }
  const target = servedHost(request, url, env);
  if (!target) return notFound();
  const res = await dispatch(
    request,
    env,
    ctx,
    url,
    target.host,
    target.verifying,
  );
  return target.verifying ? forVerification(res) : res;
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return methodNotAllowed();
    }
    try {
      return await route(request, env, ctx);
    } catch (error) {
      if (!(error instanceof LookupError)) throw error;
      // fixed message: no slug, hostname or client detail
      console.error('slingshot: lookup failed');
      return serviceUnavailable();
    }
  },
} satisfies ExportedHandler<Env>;
