import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  EMPTY_OG,
  fetchOpenGraph,
  isFetchableUrl,
  OG_MAX_BYTES,
  OG_MAX_REDIRECTS,
  OG_TIMEOUT_MS,
  OG_USER_AGENT,
  parseOpenGraph,
} from '../src/og/fetch';
import { captureLogs, mockFetch } from './helpers/fetch-mock';

const PAGE = 'https://www.example.com/post';
const ORIGIN = 'https://www.example.com';

const html = (
  body: BodyInit | null,
  contentType: string | null = 'text/html; charset=utf-8',
  status = 200,
) =>
  new Response(body, {
    status,
    headers: contentType === null ? {} : { 'content-type': contentType },
  });

const redirect = (
  location: string | null,
  status = 302,
  body: BodyInit | null = null,
) =>
  new Response(body, {
    status,
    headers: location === null ? {} : { location },
  });

const meta = (key: string, content: string, attr = 'property') =>
  `<meta ${attr}="${key}" content="${content}">`;

const parse = (head: string) =>
  parseOpenGraph(`<html><head>${head}</head><body></body></html>`, PAGE);

// A body that records whether it was cancelled and never ends unless
// read; enough to prove no connection is held open.
function watchedBody(chunk = 'x'): {
  body: ReadableStream<Uint8Array>;
  cancelled: () => boolean;
} {
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(chunk));
    },
    cancel() {
      cancelled = true;
    },
  });
  return { body, cancelled: () => cancelled };
}

describe('constants', () => {
  it('has the documented limits', () => {
    expect(OG_TIMEOUT_MS).toBe(5000);
    expect(OG_MAX_BYTES).toBe(262144);
    expect(OG_MAX_REDIRECTS).toBe(5);
    expect(OG_USER_AGENT).toBe(
      'SlingshotBot/1.0 (+https://github.com/andrewconnell/slingshot)',
    );
    expect(EMPTY_OG).toEqual({
      title: null,
      description: null,
      image: null,
      siteName: null,
    });
  });
});

describe('isFetchableUrl', () => {
  it.each([
    'https://www.example.com/post',
    'http://example.com:80/x',
    'https://example.com:443/',
  ])('allows %s', (url) => {
    expect(isFetchableUrl(url)).toBe(true);
  });

  it.each([
    'ftp://example.com/',
    'https://user:pw@example.com/',
    'https://user@example.com/',
    'https://:pw@example.com/',
    'https://example.com:8443/',
    'http://127.0.0.1/',
    'http://0x7f000001/',
    'http://0177.0.0.1/',
    'http://[::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://169.254.169.254/latest/meta-data',
    'http://10.0.0.1/',
    'http://localhost:8787/',
    'http://localhost/',
    'http://api.localhost/',
    'http://intranet/',
    'http://printer.local/',
    'http://db.internal/',
    'http://router.home.arpa/',
    'http://x.invalid/',
    'http://abc.onion/',
    'not a url',
    'http://2130706433/',
    'http://localhost./',
    'http://printer.local./',
    'http://PRINTER.LOCAL/',
    'http://127.0.0.1.nip.io/',
    'http://10-0-0-1.sslip.io/',
    'http://app-192.168.1.1.nip.io/',
    'http://example.123/',
    'http://127.1/',
    'http://0x7f.1/',
    'http://[fe80::1]/',
    'http://localhost../',
    'http://localhost%2e%2e/',
    'http://localhost\uff0e\uff0e/',
    'http://printer.local../',
    'http://metadata.google.internal../',
    'http://foo.localhost../',
    'http://foo..bar.com/',
  ])('refuses %s', (url) => {
    expect(isFetchableUrl(url)).toBe(false);
  });
});

describe('parseOpenGraph', () => {
  it('falls back to twitter and the description meta', async () => {
    expect(
      await parse(
        meta('twitter:title', 'Bird', 'name') +
          meta('twitter:image', 'https://cdn.example.com/b.png', 'name') +
          meta('description', 'Plain description', 'name') +
          '<title>Ignored</title>',
      ),
    ).toEqual({
      title: 'Bird',
      description: 'Plain description',
      image: 'https://cdn.example.com/b.png',
      siteName: null,
    });
  });

  it('prefers twitter:description over the description meta', async () => {
    const og = await parse(
      meta('description', 'Plain', 'name') +
        meta('twitter:description', 'Bird says', 'name'),
    );
    expect(og.description).toBe('Bird says');
  });

  it('falls back to the title element', async () => {
    expect(await parse('<title>Plain &amp; simple</title>')).toEqual({
      title: 'Plain & simple',
      description: null,
      image: null,
      siteName: null,
    });
  });

  it('reads only the first title element', async () => {
    const og = await parseOpenGraph(
      '<html><head><title>First</title></head><body><svg><title>Icon</title></svg></body></html>',
      PAGE,
    );
    expect(og.title).toBe('First');
  });

  it('keeps the first value of a key and reads keys case-insensitively', async () => {
    const og = await parse(
      meta('OG:Title', 'One') + meta('og:title', 'Two'),
    );
    expect(og.title).toBe('One');
  });

  it('ignores a meta tag without content', async () => {
    const og = await parse('<meta property="og:title"><title>Real</title>');
    expect(og.title).toBe('Real');
  });

  it('ignores a meta tag without property or name', async () => {
    const og = await parse('<meta content="x"><meta charset="utf-8">');
    expect(og).toEqual(EMPTY_OG);
  });

  it('treats a blank value as missing', async () => {
    const og = await parse(meta('og:title', '   ') + '<title>Real</title>');
    expect(og.title).toBe('Real');
  });

  it('refuses a javascript: image', async () => {
    expect((await parse(meta('og:image', 'javascript:alert(1)'))).image).toBeNull();
  });

  it('refuses an image that does not parse', async () => {
    expect((await parse(meta('og:image', 'http://['))).image).toBeNull();
  });

  it.each([
    ['og:image:secure_url', 'https://www.example.com/secure.png'],
    ['og:image:url', 'https://www.example.com/url.png'],
    ['twitter:image:src', 'https://www.example.com/src.png'],
  ])('takes the image from %s alone', async (key, value) => {
    expect((await parse(meta(key, value))).image).toBe(value);
  });

  it('orders image sources', async () => {
    const og = await parse(
      meta('twitter:image:src', '/5.png') +
        meta('twitter:image', '/4.png') +
        meta('og:image:url', '/3.png') +
        meta('og:image:secure_url', '/2.png') +
        meta('og:image', '/1.png'),
    );
    expect(og.image).toBe('https://www.example.com/1.png');
    const rest = await parse(
      meta('twitter:image:src', '/5.png') +
        meta('twitter:image', '/4.png') +
        meta('og:image:url', '/3.png') +
        meta('og:image:secure_url', '/2.png'),
    );
    expect(rest.image).toBe('https://www.example.com/2.png');
  });

  it('stores an image as its percent-encoded href', async () => {
    const og = await parse(meta('og:image', 'https://www.example.com/café.png'));
    expect(og.image).toBe('https://www.example.com/caf%C3%A9.png');
  });

  it('refuses an image longer than 2048 characters', async () => {
    const at = `${ORIGIN}/${'a'.repeat(2048 - ORIGIN.length - 1)}`;
    expect(at).toHaveLength(2048);
    expect((await parse(meta('og:image', at))).image).toBe(at);
    expect((await parse(meta('og:image', `${at}a`))).image).toBeNull();
  });

  it('refuses an image when the base URL does not parse', async () => {
    const og = await parseOpenGraph(
      `<head>${meta('og:image', '/card.png')}</head>`,
      'not a url',
    );
    expect(og.image).toBeNull();
  });

  it('decodes entities', async () => {
    const og = await parse(
      meta(
        'og:title',
        '&lt;b&gt; &quot;q&quot; &#39;a&#39; &apos;b&apos; x&nbsp;y &#65; &#x42; &#X43;',
      ),
    );
    expect(og.title).toBe(`<b> "q" 'a' 'b' x y A B C`);
  });

  it('decodes entities once', async () => {
    const og = await parse(meta('og:title', '&amp;lt;'));
    expect(og.title).toBe('&lt;');
  });

  it('leaves numeric entities that are not characters as written', async () => {
    const og = await parse(
      meta('og:title', `&#0; &#xD800; &#xDFFF; &#x110000; &#${'9'.repeat(40)};`),
    );
    expect(og.title).toBe(`&#0; &#xD800; &#xDFFF; &#x110000; &#${'9'.repeat(40)};`);
  });

  it('cuts long values', async () => {
    const og = await parse(
      meta('og:title', 't'.repeat(400)) +
        meta('og:description', 'd'.repeat(1200)) +
        meta('og:site_name', 's'.repeat(250)),
    );
    expect(og.title).toBe('t'.repeat(300));
    expect(og.description).toBe('d'.repeat(1000));
    expect(og.siteName).toBe('s'.repeat(200));
  });

  it('does not cut a character in half', async () => {
    const og = await parse(meta('og:title', `${'t'.repeat(299)}\u{1F600}x`));
    expect(og.title).toBe('t'.repeat(299));
  });
});

describe('fetchOpenGraph', () => {
  // Failures log a warning; capture it so the test output stays clean.
  // A test that asserts on the logs calls captureLogs() again.
  beforeEach(() => {
    captureLogs();
  });

  const FULL =
    '<html><head><title>Fallback</title>' +
    '<meta property="og:title" content="Tom &amp; Jerry">' +
    '<meta property="og:description" content="  A   story  ">' +
    '<meta property="og:image" content="/img/card.png">' +
    '<meta property="og:site_name" content="Example">' +
    '</head><body><svg><title>Icon</title></svg></body></html>';

  it('reads a full page', async () => {
    const fetched = mockFetch({ [`GET ${PAGE}`]: () => html(FULL) });
    const logs = captureLogs();
    expect(await fetchOpenGraph(PAGE)).toEqual({
      og: {
        title: 'Tom & Jerry',
        description: 'A story',
        image: 'https://www.example.com/img/card.png',
        siteName: 'Example',
      },
      failure: null,
    });
    expect(fetched.calls).toHaveLength(1);
    const [req] = fetched.calls;
    expect(req.method).toBe('GET');
    expect(req.headers.get('user-agent')).toBe(OG_USER_AGENT);
    expect(req.headers.get('accept')).toBe(
      'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
    );
    expect(req.headers.get('cookie')).toBeNull();
    expect(req.headers.get('authorization')).toBeNull();
    expect(req.redirect).toBe('manual');
    expect(logs.text()).toBe('');
  });

  it('follows a redirect and resolves against the final URL', async () => {
    const fetched = mockFetch({
      [`GET ${PAGE}`]: () => redirect('/final', 301),
      [`GET ${ORIGIN}/final`]: () =>
        html(`<head>${meta('og:image', 'img/x.png')}</head>`),
    });
    const result = await fetchOpenGraph(PAGE);
    expect(result.failure).toBeNull();
    expect(result.og.image).toBe('https://www.example.com/img/x.png');
    expect(fetched.calls.map((r) => r.url)).toEqual([PAGE, `${ORIGIN}/final`]);
  });

  it.each([301, 302, 303, 307, 308])('follows a %i', async (status) => {
    mockFetch({
      [`GET ${PAGE}`]: () => redirect('/final', status),
      [`GET ${ORIGIN}/final`]: () => html(`<title>Done</title>`),
    });
    expect((await fetchOpenGraph(PAGE)).og.title).toBe('Done');
  });

  it('cancels the body of a redirect', async () => {
    const watched = watchedBody();
    mockFetch({
      [`GET ${PAGE}`]: () => redirect('/final', 302, watched.body),
      [`GET ${ORIGIN}/final`]: () => html(`<title>Done</title>`),
    });
    expect((await fetchOpenGraph(PAGE)).og.title).toBe('Done');
    expect(watched.cancelled()).toBe(true);
  });

  it.each([
    'http://127.0.0.1/',
    'http://localhost./',
    'http://127.0.0.1.nip.io/',
    'http://169.254.169.254/latest/meta-data',
    'http://[',
    'http://localhost../',
    'http://localhost%2e%2e/',
    // fullwidth dots, percent-encoded: a header value must be Latin-1
    'http://localhost%EF%BC%8E%EF%BC%8E/',
    'http://printer.local../',
    'http://metadata.google.internal../',
    'http://foo.localhost../',
    'http://foo..bar.com/',
  ])('refuses a redirect to %s without fetching it', async (location) => {
    const fetched = mockFetch({ [`GET ${PAGE}`]: () => redirect(location) });
    const result = await fetchOpenGraph(PAGE);
    expect(result).toEqual({ og: EMPTY_OG, failure: 'blocked_url' });
    expect(fetched.calls).toHaveLength(1);
    expect(fetched.unmatched).toEqual([]);
  });

  function chain(redirects: number) {
    const routes: Record<string, () => Response> = {};
    for (let i = 0; i < redirects; i++) {
      routes[`GET ${ORIGIN}/hop${i}`] = () => redirect(`/hop${i + 1}`);
    }
    routes[`GET ${ORIGIN}/hop${redirects}`] = () => html('<title>End</title>');
    return mockFetch(routes);
  }

  it('follows five redirects', async () => {
    const fetched = chain(5);
    const result = await fetchOpenGraph(`${ORIGIN}/hop0`);
    expect(result.failure).toBeNull();
    expect(result.og.title).toBe('End');
    expect(fetched.calls).toHaveLength(6);
  });

  it('stops at the sixth redirect', async () => {
    const fetched = chain(6);
    expect(await fetchOpenGraph(`${ORIGIN}/hop0`)).toEqual({
      og: EMPTY_OG,
      failure: 'too_many_redirects',
    });
    expect(fetched.calls).toHaveLength(6);
  });

  it('fails a redirect without a location', async () => {
    mockFetch({ [`GET ${PAGE}`]: () => redirect(null) });
    expect((await fetchOpenGraph(PAGE)).failure).toBe('status');
  });

  it('fails a non-2xx response and cancels its body', async () => {
    const watched = watchedBody();
    mockFetch({ [`GET ${PAGE}`]: () => html(watched.body, 'text/html', 404) });
    expect(await fetchOpenGraph(PAGE)).toEqual({ og: EMPTY_OG, failure: 'status' });
    expect(watched.cancelled()).toBe(true);
  });

  it('fails a 304', async () => {
    mockFetch({ [`GET ${PAGE}`]: () => html(null, 'text/html', 304) });
    expect((await fetchOpenGraph(PAGE)).failure).toBe('status');
  });

  it('fails a response that is not HTML and cancels its body', async () => {
    const watched = watchedBody();
    mockFetch({ [`GET ${PAGE}`]: () => html(watched.body, 'application/pdf') });
    expect(await fetchOpenGraph(PAGE)).toEqual({ og: EMPTY_OG, failure: 'not_html' });
    expect(watched.cancelled()).toBe(true);
  });

  it('fails a response without a content type', async () => {
    // bytes, not a string: a string body gets a default text/plain type
    const res = html(new TextEncoder().encode('<title>x</title>'), null);
    expect(res.headers.get('content-type')).toBeNull();
    mockFetch({ [`GET ${PAGE}`]: () => res });
    expect((await fetchOpenGraph(PAGE)).failure).toBe('not_html');
  });

  it.each(['TEXT/HTML; charset=UTF-8', ' text/html', 'application/xhtml+xml'])(
    'reads a %s response',
    async (contentType) => {
      mockFetch({ [`GET ${PAGE}`]: () => html('<title>Yes</title>', contentType) });
      expect(await fetchOpenGraph(PAGE)).toEqual({
        og: { ...EMPTY_OG, title: 'Yes' },
        failure: null,
      });
    },
  );

  it('reads a null body as an empty page', async () => {
    mockFetch({ [`GET ${PAGE}`]: () => html(null) });
    expect(await fetchOpenGraph(PAGE)).toEqual({ og: EMPTY_OG, failure: null });
  });

  it('refuses a blocked URL without fetching it', async () => {
    const fetched = mockFetch({});
    expect(await fetchOpenGraph('http://localhost:8787/')).toEqual({
      og: EMPTY_OG,
      failure: 'blocked_url',
    });
    expect(fetched.calls).toHaveLength(0);
  });

  it('fails when fetch throws', async () => {
    const fetched = mockFetch({});
    expect(await fetchOpenGraph(PAGE)).toEqual({ og: EMPTY_OG, failure: 'network' });
    expect(fetched.unmatched).toEqual([`GET ${PAGE}`]);
  });

  it('fails when the body errors', async () => {
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error(`reset while reading ${PAGE}`));
      },
    });
    mockFetch({ [`GET ${PAGE}`]: () => html(body) });
    expect((await fetchOpenGraph(PAGE)).failure).toBe('network');
  });

  it('times out and aborts the request', async () => {
    const fetched = mockFetch({ [`GET ${PAGE}`]: () => new Promise<Response>(() => {}) });
    expect(await fetchOpenGraph(PAGE, { timeoutMs: 50 })).toEqual({
      og: EMPTY_OG,
      failure: 'timeout',
    });
    expect(fetched.calls[0].signal.aborted).toBe(true);
  });

  it('times out on a stalled body and cancels it', async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      cancel() {
        cancelled = true;
      },
    });
    mockFetch({ [`GET ${PAGE}`]: () => html(body) });
    expect(await fetchOpenGraph(PAGE, { timeoutMs: 50 })).toEqual({
      og: EMPTY_OG,
      failure: 'timeout',
    });
    await vi.waitFor(() => expect(cancelled).toBe(true));
  });

  it('stops reading at the byte cap', async () => {
    mockFetch({
      [`GET ${PAGE}`]: () => html(`${' '.repeat(300_000)}${meta('og:title', 'Late')}`),
    });
    expect(await fetchOpenGraph(PAGE)).toEqual({ og: EMPTY_OG, failure: null });

    mockFetch({
      [`GET ${PAGE}`]: () => html(`${' '.repeat(1000)}${meta('og:title', 'Late')}`),
    });
    expect((await fetchOpenGraph(PAGE)).og.title).toBe('Late');
  });

  it('reads no more than the cap from an endless body and cancels it', async () => {
    let pulled = 0;
    let cancelled = false;
    const chunk = new TextEncoder().encode(' '.repeat(16_384));
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulled += chunk.byteLength;
          controller.enqueue(chunk.slice());
        },
        cancel() {
          cancelled = true;
        },
      },
      { highWaterMark: 0 },
    );
    mockFetch({ [`GET ${PAGE}`]: () => html(body) });
    expect(await fetchOpenGraph(PAGE)).toEqual({ og: EMPTY_OG, failure: null });
    expect(cancelled).toBe(true);
    expect(pulled).toBeLessThanOrEqual(OG_MAX_BYTES + chunk.byteLength);
  });

  it('decodes a character split across chunks', async () => {
    const bytes = new TextEncoder().encode('<title>café</title>');
    const cut = bytes.indexOf(0xc3) + 1;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, cut));
        controller.enqueue(bytes.slice(cut));
        controller.close();
      },
    });
    mockFetch({ [`GET ${PAGE}`]: () => html(body) });
    expect((await fetchOpenGraph(PAGE)).og.title).toBe('café');
  });

  describe('failure results', () => {
    const SECRET = 'https://www.example.com/private?token=s3cret';
    const serve = (route: () => Response | Promise<Response>) => () =>
      mockFetch({ [`GET ${ORIGIN}/private`]: route });
    const cases: [string, () => void, string][] = [
      ['blocked_url', () => mockFetch({}), 'http://127.0.0.1/?token=s3cret'],
      ['network', () => mockFetch({}), SECRET],
      ['status', serve(() => html('', 'text/html', 500)), SECRET],
      ['not_html', serve(() => html('{}', 'application/json')), SECRET],
      ['too_many_redirects', serve(() => redirect(SECRET)), SECRET],
      ['timeout', serve(() => new Promise<Response>(() => {})), SECRET],
    ];

    it.each(cases)(
      '%s returns empty data and logs only the reason',
      async (reason, install, url) => {
        install();
        const logs = captureLogs();
        expect(await fetchOpenGraph(url, { timeoutMs: 50 })).toEqual({
          og: EMPTY_OG,
          failure: reason,
        });
        const text = logs.text();
        expect(text).toContain('og fetch failed');
        expect(text).toContain(reason);
        expect(text).not.toContain('s3cret');
        expect(text).not.toContain('example.com');
        expect(text).not.toContain('127.0.0.1');
        expect(text).toBe(`slingshot: og fetch failed {"reason":"${reason}"}`);
      },
    );

    it('returns a fresh copy of the empty data', async () => {
      mockFetch({});
      const a = await fetchOpenGraph(PAGE);
      a.og.title = 'changed';
      expect(EMPTY_OG.title).toBeNull();
      expect((await fetchOpenGraph(PAGE)).og.title).toBeNull();
    });
  });
});

describe('a non-2xx body that cannot be cancelled', () => {
  it('still resolves fetchOpenGraph', async () => {
    const body = new ReadableStream<Uint8Array>({
      cancel() {
        throw new Error('boom');
      },
    });
    mockFetch({
      'GET https://www.example.com/post': () => new Response(body, { status: 500 }),
    });
    const out = await fetchOpenGraph('https://www.example.com/post');
    expect(out.failure).toBe('status');
  });
});
