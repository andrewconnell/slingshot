// What OAuthProvider stores with a grant and hands the API handler as
// ctx.props. `via` says how the caller signed in.
export type AuthProps =
  | { v: 1; via: 'oauth'; accountId: string; identityId: string; identityKey: string }
  | { v: 1; via: 'api_token'; accountId: string; tokenId: string };

function text(record: Record<string, unknown>, name: string): string | null {
  const value = record[name];
  return typeof value === 'string' && value !== '' ? value : null;
}

// Exact shape or null; an unknown `v` or `via` is null.
export function parseAuthProps(x: unknown): AuthProps | null {
  if (typeof x !== 'object' || x === null || Array.isArray(x)) {
    return null;
  }
  const record = x as Record<string, unknown>;
  const accountId = text(record, 'accountId');
  if (record.v !== 1 || accountId === null) {
    return null;
  }
  if (record.via === 'oauth') {
    const identityId = text(record, 'identityId');
    const identityKey = text(record, 'identityKey');
    return identityId === null || identityKey === null
      ? null
      : { v: 1, via: 'oauth', accountId, identityId, identityKey };
  }
  if (record.via === 'api_token') {
    const tokenId = text(record, 'tokenId');
    return tokenId === null ? null : { v: 1, via: 'api_token', accountId, tokenId };
  }
  return null;
}
