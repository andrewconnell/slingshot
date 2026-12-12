import { exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

describe('fetch', () => {
  it('answers 501 Not Implemented', async () => {
    const res = await exports.default.fetch('https://example.test/abc+');
    expect(res.status).toBe(501);
    expect(await res.text()).toBe('Not Implemented');
  });
});
