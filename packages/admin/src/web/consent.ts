import type { ConsentDescription } from '@cloudflare/workers-oauth-provider';
import { escapeHtml } from './html';

// What approval grants (see approveConsent in sign-in.ts), whatever
// scopes the client asked for.
const GRANTED_SCOPES = ['admin'];

// The consent page body. Every string in `d` may come from the client
// (DCR or a CIMD document), so all of it is escaped. The form carries
// only the handle; the library keeps the request server-side.
export function consentPage(d: ConsentDescription, handle: string): string {
  const origin =
    d.clientDomain === undefined
      ? 'This app registered itself; its name is not verified.'
      : `Published by <strong>${escapeHtml(d.clientDomain)}</strong>.`;
  const loopback = d.redirectIsLoopback
    ? '<p class="warn"><strong>This sends access to an app on your computer.</strong> Continue only if you just started signing in from it.</p>'
    : '';
  const scopes = GRANTED_SCOPES.map((scope) => `<li>${escapeHtml(scope)}</li>`).join('');
  return `<p><strong>${escapeHtml(d.clientName)}</strong> wants to manage this Slingshot instance.</p>
<p>${origin}</p>
<p>Access will be sent to <strong>${escapeHtml(d.redirectHost)}</strong>.</p>
${loopback}
<p>It asks for:</p>
<ul>${scopes}</ul>
<form method="post" action="/authorize">
<input type="hidden" name="handle" value="${escapeHtml(handle)}">
<p>Sign in to allow it:</p>
<p><button name="provider" value="github">Continue with GitHub</button><button name="provider" value="microsoft">Continue with Microsoft</button></p>
<p><button name="decision" value="deny">Deny</button></p>
</form>`;
}
