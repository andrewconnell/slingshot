// The one scope the admin API grants and requires. Consent and sign-in
// grant it; the provider advertises and enforces it. Frozen and shared:
// pass a copy ([...GRANTED_SCOPES]) where an API wants a string[].
export const GRANTED_SCOPES: readonly string[] = Object.freeze(['admin']);
