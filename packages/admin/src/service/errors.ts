// A refusal with its own status and error code. Services and MCP tools
// throw it; createApiApp()'s onError answers it with apiError(). No
// Hono or zod import, so it works outside the API layer.
export class ApiFailure extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiFailure';
  }
}
