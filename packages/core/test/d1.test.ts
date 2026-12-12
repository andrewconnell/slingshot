import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

describe('D1 binding', () => {
  it('answers a query', async () => {
    const row = await env.DB.prepare('SELECT 1 AS one').first();
    expect(row).toEqual({ one: 1 });
  });
});
