// z comes from @hono/zod-openapi so the package keeps one zod copy.
import { z } from '@hono/zod-openapi';

// The body apiError() (src/http.ts) builds, for route definitions. It
// describes that envelope; it does not build one.
export const ErrorSchema = z
  .object({
    error: z.object({
      code: z.string().openapi({ example: 'invalid_request' }),
      message: z.string(),
    }),
  })
  .openapi('Error');

// A route's error response: the description and the Error envelope.
export function errorResponse(description: string) {
  return { description, content: { 'application/json': { schema: ErrorSchema } } };
}
