import {
  AuthorizationError,
  CimdFetchError,
  type ConsentDescription,
  type OAuthHelpers,
} from '@cloudflare/workers-oauth-provider';
import { createExecutionContext } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { createWebApp } from '../src/web/app';
import { consentPage } from '../src/web/consent';
import { authorizeErrorResponse, escapeHtml, htmlPage } from '../src/web/html';
import { captureLogs, mockFetch } from './helpers/fetch-mock';
import { clientPkce, CookieJar, ORIGIN, registerClient, startSignIn } from './helpers/oauth';

const DESCRIPTION: ConsentDescription = {
  clientId: 'client-1',
  clientName: 'Test App',
  redirectUri: 'https://client.example/cb',
  redirectHost: 'client.example',
  redirectIsLoopback: false,
  scope: ['admin'],
};

describe('escapeHtml', () => {
  it('escapes markup and quotes', () => {
    const escaped = escapeHtml(`<script>"x"&'y'</script>`);
    expect(escaped).not.toMatch(/[<>"']/);
    expect(escaped).not.toMatch(/&(?!#\d+;)/);
    expect(escaped).toBe('&#60;script&#62;&#34;x&#34;&#38;&#39;y&#39;&#60;/script&#62;');
  });
});

describe('htmlPage', () => {
  it('escapes the title and sets the page headers over extra ones', async () => {
    const res = htmlPage('<T>', '<p>body</p>', 418, new Headers({ 'Cache-Control': 'max-age=60', 'X-Extra': '1' }));
    expect(res.status).toBe(418);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-Extra')).toBe('1');
    expect(res.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
    expect(res.headers.get('Referrer-Policy')).toBe('no-referrer');
    const page = await res.text();
    expect(page).toContain('<title>&#60;T&#62;</title>');
    expect(page).toContain('<p>body</p>');
  });
});

describe('consent page', () => {
  it('escapes a hostile client name and cannot be framed', async () => {
    const client = await registerClient('<script>alert(1)</script>');
    const { page, res } = await startSignIn(new CookieJar(), client, (await clientPkce()).challenge);
    expect(res.status).toBe(200);
    expect(page).toContain('&#60;script&#62;');
    expect(page).not.toContain('<script>alert');
    expect(res.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'");
    expect(res.headers.get('X-Frame-Options')).toBe('DENY');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('marks a self-registered client as unverified', () => {
    const page = consentPage(DESCRIPTION, 'h1', ['github', 'microsoft']);
    expect(page).toContain('This app registered itself; its name is not verified.');
    expect(page).toContain('client.example');
    expect(page).toContain('<li>admin</li>');
    expect(page).toContain('<form method="post" action="/authorize">');
    expect(page).toContain('<input type="hidden" name="handle" value="h1">');
    expect(page).toContain('name="provider" value="github"');
    expect(page).toContain('name="provider" value="microsoft"');
    expect(page).toContain('name="decision" value="deny"');
    expect(page).not.toContain('on your computer');
  });

  it('lists the scopes that will be granted, not the ones requested', () => {
    const page = consentPage(
      { ...DESCRIPTION, scope: ['<b>other</b>', 'admin'] },
      'h',
      ['github', 'microsoft'],
    );
    expect(page).toContain('<ul><li>admin</li></ul>');
    expect(page).not.toContain('other');
  });

  it('warns about a loopback redirect', () => {
    const page = consentPage(
      { ...DESCRIPTION, redirectHost: '127.0.0.1', redirectIsLoopback: true },
      'h',
      ['github', 'microsoft'],
    );
    expect(page).toContain('on your computer');
  });

  it('shows the publisher of a CIMD client', () => {
    const page = consentPage(
      { ...DESCRIPTION, clientDomain: 'app.example' },
      'h',
      ['github', 'microsoft'],
    );
    expect(page).toContain('Published by <strong>app.example</strong>');
    expect(page).not.toContain('registered itself');
  });

  it('escapes every client-supplied value', () => {
    const page = consentPage(
      {
        ...DESCRIPTION,
        clientName: '<b>n</b>',
        clientDomain: '<b>d</b>',
        redirectHost: '<b>r</b>',
      },
      '"><b>h</b>',
      ['github', 'microsoft'],
    );
    expect(page).not.toContain('<b>');
  });

  it.each([
    ['github', 'Continue with GitHub', 'Continue with Microsoft'],
    ['microsoft', 'Continue with Microsoft', 'Continue with GitHub'],
  ] as const)('offers only %s when it is the only one', (provider, shown, hidden) => {
    const page = consentPage(DESCRIPTION, 'h', [provider]);
    expect(page).toContain(shown);
    expect(page).not.toContain(hidden);
  });
});

describe('authorizeErrorResponse', () => {
  it('renders locally even when the library built a redirect', async () => {
    const error = new AuthorizationError('invalid_request', {
      description: 'bad <x>',
      redirectUri: 'https://c.example/cb?<b>',
      state: 's',
    });
    expect(error.redirectTo).toBeDefined();
    const res = authorizeErrorResponse(error);
    expect(res?.status).toBe(400);
    expect(res?.headers.get('Location')).toBeNull();
    const page = (await res?.text()) ?? '';
    expect(page).toContain('bad &#60;x&#62;');
    expect(page).not.toContain('c.example');
  });

  it('renders the escaped description locally without a redirect URI', async () => {
    const res = authorizeErrorResponse(
      new AuthorizationError('invalid_request', { description: 'bad <x>' }),
      new Headers({ 'X-Extra': '1' }),
    );
    expect(res?.status).toBe(400);
    expect(res?.headers.get('Location')).toBeNull();
    expect(res?.headers.get('X-Extra')).toBe('1');
    const page = (await res?.text()) ?? '';
    expect(page).toContain('bad &#60;x&#62;');
    expect(page).toContain('Start signing in again from your app.');
  });

  it('renders a CIMD failure locally', async () => {
    const res = authorizeErrorResponse(new CimdFetchError('https://c.example/meta', new Error('x')));
    expect(res?.status).toBe(400);
    expect(await res?.text()).toContain('This app could not be verified.');
  });

  it('leaves any other error to the caller', () => {
    expect(authorizeErrorResponse(new Error('x'))).toBeNull();
  });
});

describe('callback with unexpected stored data', () => {
  // A stand-in for the library's helpers whose stored state holds
  // `data`, as if an older or broken flow had saved it.
  function helpersWith(data: unknown): OAuthHelpers {
    return {
      finishUpstream: () =>
        Promise.resolve({
          request: { redirectUri: 'https://client.example/cb', state: 'client-state' },
          data,
          headers: new Headers({ 'Set-Cookie': '__Host-oauth-upstream-x=; Max-Age=0' }),
        }),
    } as unknown as OAuthHelpers;
  }

  it.each([
    ['no nonce', { provider: 'microsoft', verifier: 'v' }],
    ['an empty nonce', { provider: 'microsoft', verifier: 'v', nonce: '' }],
    ['no verifier', { provider: 'microsoft', nonce: 'n' }],
    ['an unknown provider', { provider: 'gitlab', verifier: 'v', nonce: 'n' }],
    ['not an object', 'x'],
  ])('refuses stored state with %s before calling the provider', async (_label, data) => {
    const { calls } = mockFetch({});
    const res = await createWebApp().fetch(
      new Request(`${ORIGIN}/oauth/callback/microsoft?code=c&state=s`),
      { ...env, OAUTH_PROVIDER: helpersWith(data) } as Env,
      createExecutionContext(),
    );
    expect(res.status).toBe(400);
    expect(res.headers.get('Location')).toBeNull();
    expect(res.headers.getSetCookie()).toEqual(['__Host-oauth-upstream-x=; Max-Age=0']);
    expect(calls).toEqual([]);
  });
});

describe('web app errors', () => {
  it('answers a thrown error with a 500 page, logging only its name', async () => {
    const app = createWebApp();
    app.get('/boom', () => {
      throw new TypeError('secret detail');
    });
    const logs = captureLogs();
    const res = await app.fetch(new Request(`${ORIGIN}/boom`), env, createExecutionContext());
    expect(res.status).toBe(500);
    expect(await res.text()).toContain('Something went wrong.');
    expect(logs.text()).toBe('web error TypeError');
  });

  it('renders a local error for an authorize request without parameters', async () => {
    const res = await exports.default.fetch(`${ORIGIN}/authorize`, { redirect: 'manual' });
    expect(res.status).toBe(400);
    expect(res.headers.get('Location')).toBeNull();
  });
});
