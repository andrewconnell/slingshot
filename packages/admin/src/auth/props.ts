// What OAuthProvider stores with a grant and hands the API handler as
// ctx.props. `via` says how the caller signed in.
export type AuthProps =
  | { v: 1; via: 'oauth'; accountId: string; identityId: string; identityKey: string }
  | { v: 1; via: 'api_token'; accountId: string; tokenId: string };

// Own properties only: an inherited value never counts.
function own(record: Record<string, unknown>, name: string): unknown {
  return Object.hasOwn(record, name) ? record[name] : undefined;
}

function text(record: Record<string, unknown>, name: string): string | null {
  const value = own(record, name);
  return typeof value === 'string' && value !== '' ? value : null;
}

// Exact shape or null; an unknown `v` or `via` is null. Extra keys are
// dropped.
export function parseAuthProps(x: unknown): AuthProps | null {
  if (typeof x !== 'object' || x === null || Array.isArray(x)) {
    return null;
  }
  const record = x as Record<string, unknown>;
  const accountId = text(record, 'accountId');
  if (own(record, 'v') !== 1 || accountId === null) {
    return null;
  }
  const via = own(record, 'via');
  if (via === 'oauth') {
    const identityId = text(record, 'identityId');
    const identityKey = text(record, 'identityKey');
    return identityId === null || identityKey === null
      ? null
      : { v: 1, via: 'oauth', accountId, identityId, identityKey };
  }
  if (via === 'api_token') {
    const tokenId = text(record, 'tokenId');
    return tokenId === null ? null : { v: 1, via: 'api_token', accountId, tokenId };
  }
  return null;
}
