import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { configuredProviders, providerCredentials } from '../src/web/providers';

describe('configuredProviders', () => {
  it('lists both when both are complete', () => {
    expect(configuredProviders(env)).toEqual(['github', 'microsoft']);
  });

  it.each([
    ['the GitHub id is empty', { OAUTH_GITHUB_CLIENT_ID: '' }, ['microsoft']],
    ['the GitHub secret is empty', { OAUTH_GITHUB_CLIENT_SECRET: '' }, ['microsoft']],
    ['the GitHub secret is absent', { OAUTH_GITHUB_CLIENT_SECRET: undefined }, ['microsoft']],
    ['the Microsoft id is empty', { OAUTH_MICROSOFT_CLIENT_ID: '' }, ['github']],
    ['the Microsoft secret is empty', { OAUTH_MICROSOFT_CLIENT_SECRET: '' }, ['github']],
    ['the Microsoft secret is absent', { OAUTH_MICROSOFT_CLIENT_SECRET: undefined }, ['github']],
    ['neither has an id', { OAUTH_GITHUB_CLIENT_ID: '', OAUTH_MICROSOFT_CLIENT_ID: '' }, []],
  ])('when %s', (_label, overrides, expected) => {
    expect(configuredProviders({ ...env, ...overrides } as Env)).toEqual(expected);
  });
});

describe('providerCredentials', () => {
  it('returns the credentials of a complete provider and null otherwise', () => {
    expect(providerCredentials(env, 'github')).toEqual({
      clientId: 'test-github-client',
      clientSecret: 'test-github-secret',
    });
    expect(providerCredentials({ ...env, OAUTH_GITHUB_CLIENT_ID: '' }, 'github')).toBeNull();
  });
});
