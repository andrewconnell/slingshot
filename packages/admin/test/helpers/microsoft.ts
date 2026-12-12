import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import type { JWK, JWTPayload } from 'jose';

export const MSA_TENANT = '9188040d-6c67-4c5b-b112-36a304b66dad';
export const MSA_OID = '00000000-0000-0000-1111-222233334444';
export const WORK_TENANT = '11111111-2222-3333-4444-555555555555';
export const WORK_OID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

// A fresh RS256 key pair, its public JWKS, and a signer for ID tokens.
export async function microsoftKeys(): Promise<{
  jwks: { keys: JWK[] };
  sign(
    claims: JWTPayload,
    opts?: { kid?: string; expiresIn?: string },
  ): Promise<string>;
}> {
  const { publicKey, privateKey } = await generateKeyPair('RS256', {
    extractable: true,
  });
  const jwk = { ...(await exportJWK(publicKey)), kid: 'test-key', alg: 'RS256' };
  return {
    jwks: { keys: [jwk] },
    // expiresIn '' leaves out exp, to test that it is required
    sign: (claims, opts = {}) => {
      const jwt = new SignJWT(claims)
        .setProtectedHeader({ alg: 'RS256', kid: opts.kid ?? 'test-key' })
        .setIssuedAt();
      if (opts.expiresIn !== '') {
        jwt.setExpirationTime(opts.expiresIn ?? '10m');
      }
      return jwt.sign(privateKey);
    },
  };
}

export function msClaims(
  tid: string,
  oid: string,
  nonce: string,
  aud: string,
): JWTPayload {
  return {
    iss: `https://login.microsoftonline.com/${tid}/v2.0`,
    tid,
    oid,
    nonce,
    aud,
    sub: 'pairwise-sub',
  };
}
