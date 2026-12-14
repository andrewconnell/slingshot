import { describe, expect, it } from 'vitest';
import { appToolMeta } from '../src/mcp/apps/views';
import { createDomainViaApi, createLinkViaApi, newAccount } from './helpers/api';
import { captureLogs, mockFetch } from './helpers/fetch-mock';
import { callTool, listTools } from './helpers/mcp';

const EDITOR_URI = 'ui://slingshot/link-editor.html';
const PAGE = 'https://www.example.com/post';
const IMAGE = 'https://www.example.com/card.png';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_URL = 'data:image/png;base64,iVBORw0KGgo=';

describe('open_link_editor', () => {
  it('opens an existing link with the sorted domain list', async () => {
    const { token } = await newAccount();
    const second = await createDomainViaApi(token, `zz-${crypto.randomUUID().slice(0, 8)}.example.net`);
    const first = await createDomainViaApi(token, `aa-${crypto.randomUUID().slice(0, 8)}.example.net`);
    const link = await createLinkViaApi(token, {
      domain: second,
      slug: 'Ed',
      destination: PAGE,
      openGraph: 'skip',
    });
    const res = await callTool(token, 'open_link_editor', { id: link.id });
    expect(res.isError).toBe(false);
    expect(res.structured.link.id).toBe(link.id);
    expect(res.structured.link.shortUrl).toBe(`https://${second}/Ed`);
    expect(res.structured.domains).toEqual([first, second]);
    expect(res.structured.prefill).toEqual({ destination: null, domain: null });
    expect(res.text[0]).toBe(`Link editor for https://${second}/Ed.`);
    expect(res.text).toHaveLength(2);
  });

  it('opens a new link with no prefill', async () => {
    const { token } = await newAccount();
    const host = await createDomainViaApi(token);
    const res = await callTool(token, 'open_link_editor', {});
    expect(res.isError).toBe(false);
    expect(res.structured).toEqual({
      link: null,
      prefill: { destination: null, domain: null },
      domains: [host],
    });
    expect(res.text[0]).toBe('Link editor for a new link.');
  });

  it('prefills a destination and a domain', async () => {
    const { token } = await newAccount();
    const res = await callTool(token, 'open_link_editor', {
      destination: 'https://www.example.com',
      domain: 'Links.Example.COM.',
    });
    expect(res.structured.prefill).toEqual({
      destination: 'https://www.example.com/',
      domain: 'links.example.com',
    });
    expect(res.structured.domains).toEqual([]);
  });

  it.each(['aconn.me/x', 'https://aconn.me', '127.0.0.1', 'localhost'])(
    'prefills no domain for %s',
    async (domain) => {
      const { token } = await newAccount();
      const res = await callTool(token, 'open_link_editor', { domain });
      expect(res.isError).toBe(false);
      expect(res.structured.prefill).toEqual({ destination: null, domain: null });
    },
  );

  it("refuses another account's link as not_found", async () => {
    const owner = await newAccount();
    const host = await createDomainViaApi(owner.token);
    const link = await createLinkViaApi(owner.token, {
      domain: host,
      destination: PAGE,
      openGraph: 'skip',
    });
    const { token } = await newAccount();
    const res = await callTool(token, 'open_link_editor', { id: link.id });
    expect(res.isError).toBe(true);
    expect(res.structured.error.code).toBe('not_found');
  });

  it('refuses unknown input', async () => {
    const { token } = await newAccount();
    const res = await callTool(token, 'open_link_editor', { slug: 'x' });
    expect(res.isError).toBe(true);
    expect(res.text.join('')).toContain('Input validation error');
  });
});

describe('preview_open_graph', () => {
  it('returns the card and the image once, as structured content only', async () => {
    const { token } = await newAccount();
    mockFetch({
      [`GET ${PAGE}`]: () =>
        new Response(
          '<meta property="og:title" content="Hello"><meta property="og:image" content="/card.png">',
          { headers: { 'content-type': 'text/html' } },
        ),
      [`GET ${IMAGE}`]: () => new Response(PNG, { headers: { 'content-type': 'image/png' } }),
    });
    const res = await callTool(token, 'preview_open_graph', { destination: PAGE });
    expect(res.isError).toBe(false);
    expect(res.text).toEqual(['OpenGraph preview: Hello.']);
    expect(res.structured.image).toEqual({ url: IMAGE, dataUrl: PNG_URL });
    expect(res.structured.og.title).toBe('Hello');
  });

  it('says when the card has no title', async () => {
    const { token } = await newAccount();
    mockFetch({
      [`GET ${IMAGE}`]: () => new Response(PNG, { headers: { 'content-type': 'image/png' } }),
    });
    const res = await callTool(token, 'preview_open_graph', { image: IMAGE });
    expect(res.text).toEqual(['OpenGraph preview: no title.']);
    expect(res.structured).toEqual({
      og: null,
      failure: null,
      image: { url: IMAGE, dataUrl: PNG_URL },
      imageFailure: null,
    });
  });

  it('says when the page fetch failed', async () => {
    const { token } = await newAccount();
    captureLogs();
    mockFetch({ [`GET ${PAGE}`]: () => new Response('', { status: 404 }) });
    const res = await callTool(token, 'preview_open_graph', { destination: PAGE });
    expect(res.isError).toBe(false);
    expect(res.text).toEqual(['OpenGraph preview failed: status.']);
    expect(res.structured.failure).toBe('status');
  });

  it('refuses a call that names neither', async () => {
    const { token } = await newAccount();
    const res = await callTool(token, 'preview_open_graph', {});
    expect(res.isError).toBe(true);
    expect(res.structured.error).toEqual({
      code: 'invalid_request',
      message: 'Name a destination or an image.',
    });
  });
});

describe('editor tools in tools/list', () => {
  it('links both tools to the editor, and hides the preview from the model', async () => {
    const { token } = await newAccount();
    const tools = await listTools(token);
    const preview = tools.find((t) => t.name === 'preview_open_graph');
    expect(preview?._meta?.ui?.visibility).toEqual(['app']);
    expect(preview?._meta).toEqual(appToolMeta('link-editor', ['app']));
    const open = tools.find((t) => t.name === 'open_link_editor');
    expect(open?._meta?.ui?.resourceUri).toBe(EDITOR_URI);
    expect(open?._meta).toEqual(appToolMeta('link-editor'));
  });
});
