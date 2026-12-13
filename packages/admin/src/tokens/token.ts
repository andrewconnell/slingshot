import { base64url, sha256Hex } from '../encoding';

// `slt_` plus 32 random bytes as base64url (43 characters).
export const API_TOKEN_PATTERN = /^slt_[A-Za-z0-9_-]{43}$/;

export function generateApiToken(): string {
  return `slt_${base64url(crypto.getRandomValues(new Uint8Array(32)))}`;
}

export function isApiTokenFormat(token: string): boolean {
  return API_TOKEN_PATTERN.test(token);
}

// Lowercase hex SHA-256 of the UTF-8 token. Only this hash is stored.
export async function hashApiToken(token: string): Promise<string> {
  return sha256Hex(token);
}
