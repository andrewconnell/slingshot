import { base64url } from "../encoding";

// 32 random bytes as base64url: 43 characters.
export function randomToken(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

// PKCE (RFC 7636) S256: the challenge is base64url(SHA-256(verifier)).
export async function pkcePair(): Promise<{
  verifier: string;
  challenge: string;
}> {
  const verifier = randomToken();
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );
  return { verifier, challenge: base64url(new Uint8Array(digest)) };
}
