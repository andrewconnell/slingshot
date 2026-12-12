import { base64url } from '../encoding';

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
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(token),
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
