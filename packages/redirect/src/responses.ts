import type { RedirectStatus } from '@andrewconnell/slingshot-core';

const NOT_FOUND_HTML =
  '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
  '<title>Not found</title></head><body><h1>Not found</h1></body></html>';

export function notFound(): Response {
  return new Response(NOT_FOUND_HTML, {
    status: 404,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-robots-tag': 'noindex',
    },
  });
}

export function methodNotAllowed(): Response {
  return new Response(null, {
    status: 405,
    headers: { allow: 'GET, HEAD', 'cache-control': 'no-store' },
  });
}

export function json(body: unknown, headers?: HeadersInit): Response {
  const res = new Response(JSON.stringify(body), {
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
  for (const [name, value] of new Headers(headers)) {
    res.headers.set(name, value);
  }
  return res;
}

export function redirect(location: string, status: RedirectStatus): Response {
  return new Response(null, {
    status,
    headers: { location, 'cache-control': 'no-store' },
  });
}

export function serviceUnavailable(): Response {
  return new Response('Service Unavailable', {
    status: 503,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'retry-after': '30',
      'cache-control': 'no-store',
    },
  });
}
