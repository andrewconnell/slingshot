// The sign-in providers, and which of them this instance has set up. A
// provider is configured when its client id and client secret are both
// non-empty.
export type Provider = 'github' | 'microsoft';

export const PROVIDERS: readonly Provider[] = ['github', 'microsoft'];
export const PROVIDER_NAME: Record<Provider, string> = {
  github: 'GitHub',
  microsoft: 'Microsoft',
};

export function isProvider(value: unknown): value is Provider {
  return value === 'github' || value === 'microsoft';
}

export type ProviderCredentials = { clientId: string; clientSecret: string };

// Null when the provider is not configured.
export function providerCredentials(env: Env, provider: Provider): ProviderCredentials | null {
  const [clientId, clientSecret] =
    provider === 'github'
      ? [env.OAUTH_GITHUB_CLIENT_ID, env.OAUTH_GITHUB_CLIENT_SECRET]
      : [env.OAUTH_MICROSOFT_CLIENT_ID, env.OAUTH_MICROSOFT_CLIENT_SECRET];
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

export function configuredProviders(env: Env): readonly Provider[] {
  return PROVIDERS.filter((provider) => providerCredentials(env, provider) !== null);
}
