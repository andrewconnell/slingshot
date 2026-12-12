import type { ContentfulStatusCode } from 'hono/utils/http-status';

// The one builder of the API error envelope. Everything that answers an
// API error goes through it.
export function apiError(
  code: string,
  message: string,
  status: ContentfulStatusCode,
  headers?: HeadersInit,
): Response {
  const response = Response.json({ error: { code, message } }, { status });
  response.headers.set('Cache-Control', 'no-store');
  new Headers(headers).forEach((value, name) => response.headers.set(name, value));
  return response;
}

export function unauthorized(origin: string): Response {
  return apiError('invalid_token', 'Sign in again or use a valid API token.', 401, {
    'WWW-Authenticate': `Bearer error="invalid_token", resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
  });
}
