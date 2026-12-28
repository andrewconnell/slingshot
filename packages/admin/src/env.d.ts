// Secrets that may be absent, so cloudflare.config.ts does not declare
// them and the generated types do not hold them. The generated global
// Env extends Cloudflare.Env.
declare namespace Cloudflare {
  interface Env {
    OAUTH_GITHUB_CLIENT_SECRET?: string;
    OAUTH_MICROSOFT_CLIENT_SECRET?: string;
  }
}
