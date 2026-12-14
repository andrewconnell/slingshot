import { beforeEach, describe, expect, it, vi } from 'vitest';
import { base64, base64url } from '../src/encoding';
import {
  fetchOgImage,
  OG_IMAGE_MAX_BYTES,
  OG_IMAGE_TYPES,
  OG_USER_AGENT,
} from '../src/og/fetch';
import { captureLogs, mockFetch } from './helpers/fetch-mock';

const IMAGE = 'https://www.example.com/card.png';
const ORIGIN = 'https://www.example.com';

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = [0xff, 0xd8, 0xff, 0xe0];
const GIF = [...'GIF89a'].map((c) => c.charCodeAt(0));
const WEBP = [...'RIFF\0\0\0\0WEBPVP8 '].map((c) => c.charCodeAt(0));

const image = (
  body: BodyInit | null,
  contentType: string | null = 'image/png',
  status = 200,
  headers: Record<string, string> = {},
) =>
  new Response(body, {
    status,
    headers: { ...headers, ...(contentType === null ? {} : { 'content-type': contentType }) },
  });

// `n` bytes that start with the PNG signature.
function pngOf(n: number): Uint8Array {
  const bytes = new Uint8Array(n);
  bytes.set(PNG);
  return bytes;
}

// A body of `total` bytes in 64 KiB chunks, pulled on demand, that
// records how much was pulled and whether it was cancelled.
function streamed(total: number): {
  body: ReadableStream<Uint8Array>;
  pulled: () => number;
  cancelled: () => boolean;
} {
  let pulled = 0;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        const size = Math.min(65536, total - pulled);
        if (size === 0) {
          controller.close();
          return;
        }
        const chunk = new Uint8Array(size);
        if (pulled === 0) chunk.set(PNG);
        pulled += size;
        controller.enqueue(chunk);
      },
      cancel() {
        cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  return { body, pulled: () => pulled, cancelled: () => cancelled };
}

describe('base64', () => {
  it.each([
    [[], ''],
    [[0x66], 'Zg=='],
    [[0x66, 0x6f], 'Zm8='],
    [[0x66, 0x6f, 0x6f], 'Zm9v'],
    [[0xfb, 0xff], '+/8='],
  ])('encodes %j as %s', (bytes, text) => {
    expect(base64(new Uint8Array(bytes))).toBe(text);
  });

  it('is the base for base64url', () => {
    expect(base64url(new Uint8Array([0xfb, 0xff]))).toBe('-_8');
    expect(base64url(new Uint8Array([0x66]))).toBe('Zg');
  });
});

describe('fetchOgImage', () => {
  // Failures log a warning; capture it so the test output stays clean.
  beforeEach(() => {
    captureLogs();
  });

  it('has the documented limits', () => {
    expect(OG_IMAGE_MAX_BYTES).toBe(524288);
    expect(OG_IMAGE_TYPES).toEqual(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
  });

  it('returns a PNG as a data URL', async () => {
    const fetched = mockFetch({ [`GET ${IMAGE}`]: () => image(new Uint8Array(PNG)) });
    const logs = captureLogs();
    expect(await fetchOgImage(IMAGE)).toEqual({
      image: { url: IMAGE, dataUrl: 'data:image/png;base64,iVBORw0KGgo=' },
      failure: null,
    });
    const [req] = fetched.calls;
    expect(req.headers.get('accept')).toBe(
      'image/png,image/jpeg,image/gif,image/webp;q=0.9,*/*;q=0.1',
    );
    expect(req.headers.get('user-agent')).toBe(OG_USER_AGENT);
    expect(req.headers.get('cookie')).toBeNull();
    expect(req.redirect).toBe('manual');
    expect(logs.text()).toBe('');
  });

  it.each([
    ['image/jpeg; charset=binary', JPEG, 'image/jpeg'],
    ['IMAGE/GIF', GIF, 'image/gif'],
    [' image/webp ', WEBP, 'image/webp'],
  ])('accepts %j', async (contentType, bytes, type) => {
    mockFetch({ [`GET ${IMAGE}`]: () => image(new Uint8Array(bytes), contentType) });
    const result = await fetchOgImage(IMAGE);
    expect(result.failure).toBeNull();
    expect(result.image?.dataUrl).toBe(`data:${type};base64,${base64(new Uint8Array(bytes))}`);
  });

  it('follows a redirect and returns the final URL', async () => {
    mockFetch({
      [`GET ${IMAGE}`]: () => new Response(null, { status: 301, headers: { location: '/b.png' } }),
      [`GET ${ORIGIN}/b.png`]: () => image(new Uint8Array(PNG)),
    });
    expect((await fetchOgImage(IMAGE)).image?.url).toBe(`${ORIGIN}/b.png`);
  });

  it.each([
    ['text/html', new TextEncoder().encode('<html></html>')],
    ['image/svg+xml', new TextEncoder().encode('<svg onload="alert(1)"></svg>')],
    [null, new Uint8Array(PNG)],
  ])('refuses a %s response as not_image', async (contentType, bytes) => {
    mockFetch({ [`GET ${IMAGE}`]: () => image(bytes, contentType) });
    expect(await fetchOgImage(IMAGE)).toEqual({ image: null, failure: 'not_image' });
  });

  it.each([
    ['an SVG', new TextEncoder().encode('<svg onload="alert(1)"></svg>')],
    ['HTML', new TextEncoder().encode('<html><script>x</script></html>')],
    ['a JPEG', new Uint8Array(JPEG)],
    ['an empty body', new Uint8Array()],
  ])('refuses %s labelled image/png as not_image', async (_name, bytes) => {
    mockFetch({ [`GET ${IMAGE}`]: () => image(bytes, 'image/png') });
    expect(await fetchOgImage(IMAGE)).toEqual({ image: null, failure: 'not_image' });
  });

  it('refuses a null body as not_image', async () => {
    mockFetch({ [`GET ${IMAGE}`]: () => image(null) });
    expect(await fetchOgImage(IMAGE)).toEqual({ image: null, failure: 'not_image' });
  });

  it('refuses a short WebP-like body', async () => {
    mockFetch({
      [`GET ${IMAGE}`]: () => image(new TextEncoder().encode('RIFF'), 'image/webp'),
    });
    expect((await fetchOgImage(IMAGE)).failure).toBe('not_image');
  });

  it('refuses a content-length above the cap without reading the body', async () => {
    const watched = streamed(600000);
    mockFetch({
      [`GET ${IMAGE}`]: () =>
        image(watched.body, 'image/png', 200, { 'content-length': '600000' }),
    });
    expect(await fetchOgImage(IMAGE)).toEqual({ image: null, failure: 'too_large' });
    expect(watched.pulled()).toBe(0);
    expect(watched.cancelled()).toBe(true);
  });

  it('refuses a body over the cap and cancels the stream', async () => {
    const watched = streamed(OG_IMAGE_MAX_BYTES + 1);
    mockFetch({ [`GET ${IMAGE}`]: () => image(watched.body) });
    expect(await fetchOgImage(IMAGE)).toEqual({ image: null, failure: 'too_large' });
    expect(watched.cancelled()).toBe(true);
    expect(watched.pulled()).toBe(OG_IMAGE_MAX_BYTES + 1);
  });

  it('reads no more than the cap and one chunk from an endless body', async () => {
    const watched = streamed(Number.MAX_SAFE_INTEGER);
    mockFetch({ [`GET ${IMAGE}`]: () => image(watched.body) });
    expect((await fetchOgImage(IMAGE)).failure).toBe('too_large');
    expect(watched.cancelled()).toBe(true);
    expect(watched.pulled()).toBeLessThanOrEqual(OG_IMAGE_MAX_BYTES + 65536);
  });

  it('accepts a body of exactly the cap', async () => {
    const bytes = pngOf(OG_IMAGE_MAX_BYTES);
    mockFetch({
      [`GET ${IMAGE}`]: () =>
        image(bytes, 'image/png', 200, { 'content-length': String(OG_IMAGE_MAX_BYTES) }),
    });
    const result = await fetchOgImage(IMAGE);
    expect(result.failure).toBeNull();
    expect(result.image?.dataUrl).toBe(`data:image/png;base64,${base64(bytes)}`);
  });

  it('accepts a streamed body of exactly the cap', async () => {
    const watched = streamed(OG_IMAGE_MAX_BYTES);
    mockFetch({ [`GET ${IMAGE}`]: () => image(watched.body) });
    const result = await fetchOgImage(IMAGE);
    expect(result.failure).toBeNull();
    expect(result.image?.dataUrl).toBe(`data:image/png;base64,${base64(pngOf(OG_IMAGE_MAX_BYTES))}`);
  });

  it('refuses a redirect to a private address without fetching it', async () => {
    const fetched = mockFetch({
      [`GET ${IMAGE}`]: () =>
        new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/x' } }),
    });
    expect(await fetchOgImage(IMAGE)).toEqual({ image: null, failure: 'blocked_url' });
    expect(fetched.calls).toHaveLength(1);
    expect(fetched.unmatched).toEqual([]);
  });

  it('refuses a blocked URL without fetching it', async () => {
    const fetched = mockFetch({});
    expect(await fetchOgImage('http://localhost/x.png')).toEqual({
      image: null,
      failure: 'blocked_url',
    });
    expect(fetched.calls).toHaveLength(0);
  });

  it('stops at the sixth redirect', async () => {
    const routes: Record<string, () => Response> = {};
    for (let i = 0; i <= 6; i++) {
      routes[`GET ${ORIGIN}/hop${i}`] = () =>
        new Response(null, { status: 302, headers: { location: `/hop${i + 1}` } });
    }
    const fetched = mockFetch(routes);
    expect((await fetchOgImage(`${ORIGIN}/hop0`)).failure).toBe('too_many_redirects');
    expect(fetched.calls).toHaveLength(6);
  });

  it('fails a 404 as status', async () => {
    mockFetch({ [`GET ${IMAGE}`]: () => image(new Uint8Array(PNG), 'image/png', 404) });
    expect(await fetchOgImage(IMAGE)).toEqual({ image: null, failure: 'status' });
  });

  it('fails when fetch throws', async () => {
    mockFetch({});
    expect((await fetchOgImage(IMAGE)).failure).toBe('network');
  });

  it('fails when the body errors', async () => {
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error(`reset while reading ${IMAGE}`));
      },
    });
    mockFetch({ [`GET ${IMAGE}`]: () => image(body) });
    expect((await fetchOgImage(IMAGE)).failure).toBe('network');
  });

  it('times out on a stalled body and cancels it', async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      cancel() {
        cancelled = true;
      },
    });
    mockFetch({ [`GET ${IMAGE}`]: () => image(body) });
    expect(await fetchOgImage(IMAGE, { timeoutMs: 50 })).toEqual({
      image: null,
      failure: 'timeout',
    });
    await vi.waitFor(() => expect(cancelled).toBe(true));
  });

  it('times out and aborts the request', async () => {
    const fetched = mockFetch({ [`GET ${IMAGE}`]: () => new Promise<Response>(() => {}) });
    expect((await fetchOgImage(IMAGE, { timeoutMs: 50 })).failure).toBe('timeout');
    expect(fetched.calls[0].signal.aborted).toBe(true);
  });

  it('logs only the reason of a failure', async () => {
    const secret = 'https://www.example.com/private.png?token=s3cret';
    mockFetch({ [`GET ${ORIGIN}/private.png`]: () => image(new Uint8Array(PNG), 'text/html') });
    const logs = captureLogs();
    expect((await fetchOgImage(secret)).failure).toBe('not_image');
    expect(logs.text()).toBe('slingshot: og image fetch failed {"reason":"not_image"}');
  });
});
