import { describe, expect, it } from 'vitest';
import { callApi, newAccount } from './helpers/api';
import { captureLogs, mockFetch } from './helpers/fetch-mock';

const PAGE = 'https://www.example.com/post';
const IMAGE = 'https://www.example.com/card.png';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_URL = 'data:image/png;base64,iVBORw0KGgo=';

const page = (head: string) =>
  new Response(`<html><head>${head}</head></html>`, {
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
const png = () => new Response(PNG, { headers: { 'content-type': 'image/png' } });

const query = (params: Record<string, string>) => `/og-preview?${new URLSearchParams(params)}`;

describe('GET /api/og-preview', () => {
  it('previews a destination with its OpenGraph image', async () => {
    const { token } = await newAccount();
    mockFetch({
      [`GET ${PAGE}`]: () =>
        page(
          '<meta property="og:title" content="Hello">' +
            '<meta property="og:image" content="/card.png">',
        ),
      [`GET ${IMAGE}`]: png,
    });
    const res = await callApi(token, 'GET', query({ destination: PAGE }));
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.body).toEqual({
      og: { title: 'Hello', description: null, image: IMAGE, siteName: null },
      failure: null,
      image: { url: IMAGE, dataUrl: PNG_URL },
      imageFailure: null,
    });
  });

  it('prefers the image parameter over the page image', async () => {
    const { token } = await newAccount();
    const fetched = mockFetch({
      [`GET ${PAGE}`]: () => page('<meta property="og:image" content="/other.png">'),
      [`GET ${IMAGE}`]: png,
    });
    const res = await callApi(token, 'GET', query({ destination: PAGE, image: IMAGE }));
    expect(res.body.image).toEqual({ url: IMAGE, dataUrl: PNG_URL });
    expect(fetched.calls.map((r) => r.url)).toEqual([PAGE, IMAGE]);
  });

  it('fetches only the image when no destination is named', async () => {
    const { token } = await newAccount();
    const fetched = mockFetch({ [`GET ${IMAGE}`]: png });
    const res = await callApi(token, 'GET', query({ image: IMAGE }));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      og: null,
      failure: null,
      image: { url: IMAGE, dataUrl: PNG_URL },
      imageFailure: null,
    });
    expect(fetched.calls).toHaveLength(1);
  });

  it('fetches no image when the page has none', async () => {
    const { token } = await newAccount();
    const fetched = mockFetch({ [`GET ${PAGE}`]: () => page('<title>T</title>') });
    const res = await callApi(token, 'GET', query({ destination: PAGE }));
    expect(res.body).toEqual({
      og: { title: 'T', description: null, image: null, siteName: null },
      failure: null,
      image: null,
      imageFailure: null,
    });
    expect(fetched.calls).toHaveLength(1);
  });

  it('reports an image failure', async () => {
    const { token } = await newAccount();
    captureLogs();
    mockFetch({
      [`GET ${IMAGE}`]: () =>
        new Response('<svg/>', { headers: { 'content-type': 'image/svg+xml' } }),
    });
    const res = await callApi(token, 'GET', query({ image: IMAGE }));
    expect(res.body).toMatchObject({ image: null, imageFailure: 'not_image' });
  });

  it('reports a page fetch failure with empty fields', async () => {
    const { token } = await newAccount();
    captureLogs();
    mockFetch({ [`GET ${PAGE}`]: () => new Response('', { status: 500 }) });
    const res = await callApi(token, 'GET', query({ destination: PAGE }));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      og: { title: null, description: null, image: null, siteName: null },
      failure: 'status',
      image: null,
      imageFailure: null,
    });
  });

  it('refuses a request that names neither', async () => {
    const { token } = await newAccount();
    const res = await callApi(token, 'GET', '/og-preview');
    expect(res.status).toBe(400);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.body.error).toEqual({
      code: 'invalid_request',
      message: 'Name a destination or an image.',
    });
  });

  it('refuses a destination that is not an http URL', async () => {
    const { token } = await newAccount();
    const res = await callApi(token, 'GET', query({ destination: 'javascript:alert(1)' }));
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('invalid_request');
  });
});
