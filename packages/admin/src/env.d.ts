// Secrets that may be absent, so wrangler.toml does not list them as
// required and `wrangler types` does not generate them.
// Both the global Env and Cloudflare.Env extend this generated base.
interface __BaseEnv_Env {
  OAUTH_GITHUB_CLIENT_SECRET?: string;
  OAUTH_MICROSOFT_CLIENT_SECRET?: string;
}
