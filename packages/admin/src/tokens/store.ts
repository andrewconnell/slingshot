import { generateApiToken, hashApiToken, isApiTokenFormat } from "./token";

export interface TokenSummary {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

// last_used_at is written at most once per this window.
const LAST_USED_WINDOW_MS = 60_000;

// The one place a D1 row is narrowed. A nullable column also accepts null.
function column(row: unknown, name: string, nullable: true): string | null;
function column(row: unknown, name: string, nullable?: false): string;
function column(row: unknown, name: string, nullable = false): string | null {
  const value =
    typeof row === "object" && row !== null
      ? (row as Record<string, unknown>)[name]
      : undefined;
  if (typeof value === "string" || (nullable && value === null)) {
    return value;
  }
  throw new Error("api_token row has an unexpected shape");
}

function summaryFromRow(row: unknown): TokenSummary {
  return {
    id: column(row, "id"),
    name: column(row, "name"),
    createdAt: column(row, "created_at"),
    lastUsedAt: column(row, "last_used_at", true),
    revokedAt: column(row, "revoked_at", true),
  };
}

// The plaintext is returned here once; only its hash is stored.
export async function createApiToken(
  db: D1Database,
  accountId: string,
  name: string,
  now: Date,
): Promise<{ token: string; summary: TokenSummary }> {
  const token = generateApiToken();
  const id = crypto.randomUUID();
  const createdAt = now.toISOString();
  await db
    .prepare(
      "INSERT INTO api_token (id, account_id, name, token_hash, created_at) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(id, accountId, name, await hashApiToken(token), createdAt)
    .run();
  return {
    token,
    summary: { id, name, createdAt, lastUsedAt: null, revokedAt: null },
  };
}

export async function listApiTokens(
  db: D1Database,
  accountId: string,
): Promise<TokenSummary[]> {
  const { results } = await db
    .prepare(
      `SELECT id, name, created_at, last_used_at, revoked_at FROM api_token
       WHERE account_id = ? ORDER BY created_at DESC, id`,
    )
    .bind(accountId)
    .all();
  return results.map(summaryFromRow);
}

// Revoking twice keeps the first time and still returns true.
export async function revokeApiToken(
  db: D1Database,
  accountId: string,
  id: string,
  now: Date,
): Promise<boolean> {
  const result = await db
    .prepare(
      "UPDATE api_token SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ? AND account_id = ?",
    )
    .bind(now.toISOString(), id, accountId)
    .run();
  return result.meta.changes === 1;
}

export async function resolveApiToken(
  db: D1Database,
  token: string,
  now: Date,
): Promise<{ tokenId: string; accountId: string } | null> {
  if (!isApiTokenFormat(token)) {
    return null;
  }
  const row = await db
    .prepare(
      "SELECT id, account_id FROM api_token WHERE token_hash = ? AND revoked_at IS NULL",
    )
    .bind(await hashApiToken(token))
    .first();
  if (row === null) {
    return null;
  }
  const tokenId = column(row, "id");
  const accountId = column(row, "account_id");
  await db
    .prepare(
      "UPDATE api_token SET last_used_at = ? WHERE id = ? AND revoked_at IS NULL AND (last_used_at IS NULL OR last_used_at < ?)",
    )
    .bind(
      now.toISOString(),
      tokenId,
      new Date(now.getTime() - LAST_USED_WINDOW_MS).toISOString(),
    )
    .run();
  return { tokenId, accountId };
}
