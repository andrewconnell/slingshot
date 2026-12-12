import { env } from 'cloudflare:workers';
import { it, expect } from 'vitest';

it('binds OAUTH_KV', () => expect(env.OAUTH_KV).toBeDefined());
it('holds no Cloudflare API token', () => {
  expect(Object.keys(env).filter((k) => /API_TOKEN|CLOUDFLARE_ACCOUNT_ID/.test(k))).toEqual([]);
});
