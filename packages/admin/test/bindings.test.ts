import { env } from 'cloudflare:workers';
import { it, expect } from 'vitest';

it('binds OAUTH_KV', () => expect(env.OAUTH_KV).toBeDefined());
it('holds only the analytics read token (ADR 0025)', () => {
  expect(
    Object.keys(env)
      .filter((k) => /TOKEN|API_KEY|CLOUDFLARE_ACCOUNT_ID/.test(k))
      .sort(),
  ).toEqual(['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_WORKER_ADMIN_ANALYTICS_TOKEN']);
});
