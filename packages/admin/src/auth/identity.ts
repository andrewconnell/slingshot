// The v1 instance has one account; every sign-in maps to it.
export const DEFAULT_ACCOUNT_ID = '00000000-0000-4000-8000-000000000001';

// The one place the identity SELECT row is narrowed.
function narrow(row: unknown): { identityId: string; accountId: string } {
  const record = typeof row === 'object' && row !== null ? (row as Record<string, unknown>) : {};
  const { id, account_id: accountId } = record;
  if (typeof id !== 'string' || typeof accountId !== 'string') {
    throw new Error('identity row has an unexpected shape');
  }
  return { identityId: id, accountId };
}

// Creates the default account and the identity on first sign-in; later
// calls return the same ids. For Microsoft, subject is `<tid>/<oid>`.
export async function ensureIdentity(
  db: D1Database,
  provider: 'github' | 'microsoft',
  subject: string,
  now: Date,
): Promise<{ identityId: string; accountId: string }> {
  const at = now.toISOString();
  const [, , selected] = await db.batch([
    db
      .prepare(
        `INSERT INTO account (id, name, created_at, updated_at) VALUES (?, 'default', ?, ?)
         ON CONFLICT (id) DO NOTHING`,
      )
      .bind(DEFAULT_ACCOUNT_ID, at, at),
    db
      .prepare(
        `INSERT INTO identity (id, account_id, provider, subject, created_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (provider, subject) DO NOTHING`,
      )
      .bind(crypto.randomUUID(), DEFAULT_ACCOUNT_ID, provider, subject, at),
    db
      .prepare('SELECT id, account_id FROM identity WHERE provider = ? AND subject = ?')
      .bind(provider, subject),
  ]);
  return narrow(selected?.results[0]);
}
