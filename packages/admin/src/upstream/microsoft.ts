import { createLocalJWKSet, jwtVerify } from "jose";
import type { JSONWebKeySet } from "jose";
import { microsoftIdentityKey } from "../config";
import { fetchJson, isRecord, UpstreamError } from "./errors";
import type { UpstreamIdentity } from "./errors";

// Multi-tenant: personal and any work account. The issuer is not fixed;
// it is checked per token against the token's own tenant id.
export const MICROSOFT_AUTHORITY = "https://login.microsoftonline.com/common";

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function microsoftAuthorizeUrl(o: {
  clientId: string;
  redirectUri: string;
  state: string;
  challenge: string;
  nonce: string;
}): string {
  const url = new URL(`${MICROSOFT_AUTHORITY}/oauth2/v2.0/authorize`);
  url.searchParams.set("client_id", o.clientId);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", o.redirectUri);
  url.searchParams.set("response_mode", "query");
  url.searchParams.set("scope", "openid profile");
  url.searchParams.set("state", o.state);
  url.searchParams.set("nonce", o.nonce);
  url.searchParams.set("code_challenge", o.challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("prompt", "select_account");
  return url.href;
}

// Exchanges the code, then validates the ID token against Microsoft's
// published keys. The identity is the tenant and object id pair.
export async function microsoftIdentity(o: {
  code: string;
  verifier: string;
  nonce: string;
  redirectUri: string;
  clientId: string;
  clientSecret: string;
  now?: Date;
}): Promise<UpstreamIdentity> {
  const token = await fetchJson(
    "microsoft token",
    `${MICROSOFT_AUTHORITY}/oauth2/v2.0/token`,
    {
      method: "POST",
      headers: { Accept: "application/json" },
      body: new URLSearchParams({
        client_id: o.clientId,
        client_secret: o.clientSecret,
        grant_type: "authorization_code",
        code: o.code,
        redirect_uri: o.redirectUri,
        code_verifier: o.verifier,
        scope: "openid profile",
      }),
    },
  );
  if (!isRecord(token) || typeof token.id_token !== "string") {
    throw new UpstreamError("microsoft token: no id token");
  }
  const jwks = await fetchJson(
    "microsoft keys",
    `${MICROSOFT_AUTHORITY}/discovery/v2.0/keys`,
    { headers: { Accept: "application/json" } },
  );

  if (!isRecord(jwks) || !Array.isArray(jwks.keys)) {
    throw new UpstreamError("microsoft keys: not a key set");
  }

  let claims: Record<string, unknown>;
  try {
    const verified = await jwtVerify(
      token.id_token,
      createLocalJWKSet(jwks as unknown as JSONWebKeySet),
      {
        audience: o.clientId,
        algorithms: ["RS256"],
        requiredClaims: ["exp"],
        clockTolerance: 60,
        currentDate: o.now,
      },
    );
    claims = verified.payload;
  } catch {
    throw new UpstreamError("microsoft id token: verification failed");
  }

  const { tid, oid, iss, nonce } = claims;
  if (
    typeof tid !== "string" ||
    !GUID.test(tid) ||
    typeof oid !== "string" ||
    !GUID.test(oid)
  ) {
    throw new UpstreamError("microsoft id token: invalid tenant or object id");
  }
  // the issuer must name the token's own tenant, never "common"
  if (iss !== `https://login.microsoftonline.com/${tid}/v2.0`) {
    throw new UpstreamError("microsoft id token: issuer does not match tenant");
  }
  if (nonce !== o.nonce) {
    throw new UpstreamError("microsoft id token: nonce mismatch");
  }
  const key = microsoftIdentityKey(tid, oid);
  return {
    provider: "microsoft",
    subject: key.slice("microsoft:".length),
    key,
  };
}
