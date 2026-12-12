import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { base64url, base64urlDecode } from '../src/encoding';
import {
  API_TOKEN_PATTERN,
  generateApiToken,
  hashApiToken,
  isApiTokenFormat,
} from '../src/tokens/token';
import {
  createApiToken,
  listApiTokens,
  resolveApiToken,
  revokeApiToken,
} from '../src/tokens/store';

const NOW = new Date('2026-12-12T00:00:00.000Z');

// Each test seeds its own account under a fresh id.
async function seedAccount(): Promise<string> {
  const id = crypto.randomUUID();
  const at = NOW.toISOString();
  await env.DB.prepare(
    'INSERT INTO account (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)',
  )
    .bind(id, 'test', at, at)
    .run();
  return id;
}

function tokenRow(id: string) {
  return env.DB.prepare('SELECT * FROM api_token WHERE id = ?')
    .bind(id)
    .first();
}

function later(seconds: number): Date {
  return new Date(NOW.getTime() + seconds * 1000);
}

describe('base64url', () => {
  it('encodes without padding using the url alphabet', () => {
    expect(base64url(new Uint8Array([0xfb, 0xff]))).toBe('-_8');
    expect(base64url(new Uint8Array([]))).toBe('');
    expect(base64url(new Uint8Array(32))).toHaveLength(43);
  });

  it('decodes what it encodes, for 0 to 3 trailing bytes', () => {
    for (const length of [0, 1, 2, 3, 4, 5, 6, 32]) {
      const bytes = Uint8Array.from({ length }, (_, i) => (i * 97 + 0xfb) % 256);
      expect(base64urlDecode(base64url(bytes))).toEqual(bytes);
    }
  });

  it('returns null for a bad character or a length of 1 mod 4', () => {
    expect(base64urlDecode('!!!')).toBeNull();
    expect(base64urlDecode('ab=c')).toBeNull();
    expect(base64urlDecode('a')).toBeNull();
    expect(base64urlDecode('abcde')).toBeNull();
  });
});

describe('API token format', () => {
  it('generates distinct well-formed tokens', () => {
    const token = generateApiToken();
    expect(token).toMatch(API_TOKEN_PATTERN);
    expect(generateApiToken()).not.toBe(token);
  });

  it('rejects malformed tokens', () => {
    expect(isApiTokenFormat('slt_short')).toBe(false);
    expect(isApiTokenFormat('a:b:c')).toBe(false);
    expect(isApiTokenFormat(generateApiToken())).toBe(true);
  });

  it('hashes to lowercase hex SHA-256 of the UTF-8 token', async () => {
    const token = 'slt_' + 'A'.repeat(43);
    const digest = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(token),
    );
    const expected = [...new Uint8Array(digest)]
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    const hash = await hashApiToken(token);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).toBe(expected);
  });
});

describe('API token store', () => {
  it('stores only the hash', async () => {
    const accountId = await seedAccount();
    const { token, summary } = await createApiToken(
      env.DB,
      accountId,
      'ci',
      NOW,
    );
    const row = await tokenRow(summary.id);
    expect(row?.token_hash).toBe(await hashApiToken(token));
    for (const value of Object.values(row ?? {})) {
      expect(String(value)).not.toContain(token);
    }
  });

  it('lists own tokens only, with exactly the summary keys', async () => {
    const accountId = await seedAccount();
    const otherId = await seedAccount();
    const { summary } = await createApiToken(env.DB, accountId, 'ci', NOW);
    await createApiToken(env.DB, otherId, 'other', NOW);
    const list = await listApiTokens(env.DB, accountId);
    expect(list).toEqual([
      {
        id: summary.id,
        name: 'ci',
        createdAt: NOW.toISOString(),
        lastUsedAt: null,
        revokedAt: null,
      },
    ]);
    expect(Object.keys(list[0]!).sort()).toEqual([
      'createdAt',
      'id',
      'lastUsedAt',
      'name',
      'revokedAt',
    ]);
    expect(summary).toEqual(list[0]);
  });

  it('resolves a token and throttles last_used_at to once a minute', async () => {
    const accountId = await seedAccount();
    const { token, summary } = await createApiToken(
      env.DB,
      accountId,
      'ci',
      NOW,
    );
    expect(await resolveApiToken(env.DB, token, NOW)).toEqual({
      tokenId: summary.id,
      accountId,
    });
    expect((await tokenRow(summary.id))?.last_used_at).toBe(NOW.toISOString());
    await resolveApiToken(env.DB, token, later(30));
    expect((await tokenRow(summary.id))?.last_used_at).toBe(NOW.toISOString());
    await resolveApiToken(env.DB, token, later(61));
    expect((await tokenRow(summary.id))?.last_used_at).toBe(
      later(61).toISOString(),
    );
    const [listed] = await listApiTokens(env.DB, accountId);
    expect(listed?.lastUsedAt).toBe(later(61).toISOString());
  });

  it('revokes idempotently and scoped to the account', async () => {
    const accountId = await seedAccount();
    const otherId = await seedAccount();
    const { token, summary } = await createApiToken(
      env.DB,
      accountId,
      'ci',
      NOW,
    );
    expect(await revokeApiToken(env.DB, otherId, summary.id, NOW)).toBe(false);
    expect(await resolveApiToken(env.DB, token, NOW)).not.toBeNull();
    expect(
      await revokeApiToken(env.DB, accountId, crypto.randomUUID(), NOW),
    ).toBe(false);
    expect(await revokeApiToken(env.DB, accountId, summary.id, NOW)).toBe(true);
    expect(await resolveApiToken(env.DB, token, NOW)).toBeNull();
    expect(await revokeApiToken(env.DB, accountId, summary.id, later(10))).toBe(
      true,
    );
    expect((await tokenRow(summary.id))?.revoked_at).toBe(NOW.toISOString());
    const [listed] = await listApiTokens(env.DB, accountId);
    expect(listed?.revokedAt).toBe(NOW.toISOString());
  });

  it('returns null for an unknown token', async () => {
    expect(await resolveApiToken(env.DB, generateApiToken(), NOW)).toBeNull();
  });

  it('returns null for a malformed token without querying', async () => {
    const db = {
      prepare: () => {
        throw new Error('must not query');
      },
    } as unknown as D1Database;
    expect(await resolveApiToken(db, 'not-a-token', NOW)).toBeNull();
  });
});

describe('row narrowing', () => {
  function stubDb(stmt: object): D1Database {
    return { prepare: () => ({ bind: () => stmt }) } as unknown as D1Database;
  }
  const message = /^api_token row has an unexpected shape$/;

  it('rejects a column of the wrong type', async () => {
    const db = stubDb({ all: async () => ({ results: [{ id: 1 }] }) });
    await expect(listApiTokens(db, 'a')).rejects.toThrowError(message);
  });

  it('rejects a non-object row', async () => {
    const db = stubDb({ all: async () => ({ results: [null] }) });
    await expect(listApiTokens(db, 'a')).rejects.toThrowError(message);
  });

  it('rejects a bad row when resolving', async () => {
    const db = stubDb({ first: async () => ({ id: 'x', account_id: 2 }) });
    await expect(resolveApiToken(db, generateApiToken(), NOW)).rejects.toThrowError(
      message,
    );
  });
});
