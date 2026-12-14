import { beforeEach, describe, expect, it } from 'vitest';
import type { ToolOutcome } from '../shared/bridge';
import { mountView } from '../shared/mount';
import {
  createArgs,
  type EditorState,
  formOf,
  initialState,
  parseEditor,
  parseLink,
  updateArgs,
  withPreview,
} from '../link-editor/model';
import { linkEditorView } from '../link-editor/view';
import { type FakeBridge, fakeBridge, flush } from './helpers/fake-bridge';

const UNEXPECTED = 'The tool returned an unexpected result.';
const ID = '11111111-1111-4111-8111-111111111111';
const PNG_URL = 'data:image/png;base64,iVBORw0KGgo=';
const EMPTY_OG = { title: null, description: null, image: null, siteName: null };

const LINK = {
  id: ID,
  domain: 'aconn.me',
  slug: 'promo',
  shortUrl: 'https://aconn.me/promo',
  destination: 'https://www.example.com/post',
  title: 'Old',
  status: 302,
  tags: ['a'],
  utm: { source: null, medium: 'email', campaign: null, term: null, content: null },
  startsAt: null,
  expiresAt: '2026-12-31T00:00:00.000Z',
  expiredDestination: null,
  og: { title: 'Fetched', description: 'Fetched text', image: null, siteName: 'Example' },
  ogOverrides: EMPTY_OG,
  ogPassthrough: false,
  health: { status: null, httpStatus: null, checkedAt: null },
  source: 'created',
  shortioId: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
};

const DOMAINS = ['aconn.me', 'links.example.com'];

function opened(
  link: unknown = null,
  prefill: { destination: string | null; domain: string | null } = { destination: null, domain: null },
) {
  return { link, prefill, domains: DOMAINS };
}

function ok(data: Record<string, unknown>): ToolOutcome {
  return { ok: true, data };
}

function failed(code: string, message: string): ToolOutcome {
  return { ok: false, code, message };
}

function previewData(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    og: { title: 'Card title', description: 'Card text', image: 'https://www.example.com/c.png', siteName: 'Site' },
    failure: null,
    image: { url: 'https://www.example.com/c.png', dataUrl: PNG_URL },
    imageFailure: null,
    ...over,
  };
}

const app = (): HTMLElement => document.getElementById('app') as HTMLElement;

function field(name: string): HTMLInputElement | HTMLSelectElement {
  const el = app().querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`);
  if (!el) throw new Error(`no ${name} field`);
  return el;
}

// Types a value into a field the way a user does: the value, then an
// input event.
function type(name: string, value: string): void {
  const el = field(name);
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function button(label: string): HTMLButtonElement {
  const found = [...app().querySelectorAll('button')].find((b) => b.textContent?.trim() === label);
  if (!found) throw new Error(`no ${label} button`);
  return found;
}

function optionsOf(name: string): string[] {
  return [...field(name).querySelectorAll('option')].map((o) => o.value);
}

// The option the markup selects. happy-dom 21 picks the wrong option for
// a `selected` attribute set through innerHTML, so tests read the
// attribute; browsers honour it.
function selectedOf(name: string): string | undefined {
  return field(name).querySelector<HTMLOptionElement>('option[selected]')?.value;
}

// Mounts the view and delivers one open_link_editor result.
async function shown(
  data: Record<string, unknown> = opened(),
  answer?: (name: string) => ToolOutcome,
): Promise<{ bridge: FakeBridge; view: { state(): EditorState } }> {
  const bridge = fakeBridge();
  if (answer) bridge.callTool.mockImplementation(async (name) => answer(name));
  const view = mountView(document, bridge, linkEditorView);
  await flush();
  bridge.emitResult(ok(data));
  await flush();
  return { bridge, view };
}

beforeEach(() => {
  document.body.innerHTML = '<main id="app"></main>';
});

describe('parseLink', () => {
  it('reads a link', () => {
    expect(parseLink(LINK)).toEqual({
      id: ID,
      domain: 'aconn.me',
      slug: 'promo',
      shortUrl: 'https://aconn.me/promo',
      destination: 'https://www.example.com/post',
      title: 'Old',
      status: 302,
      tags: ['a'],
      utm: LINK.utm,
      startsAt: null,
      expiresAt: '2026-12-31T00:00:00.000Z',
      expiredDestination: null,
      og: LINK.og,
      ogOverrides: EMPTY_OG,
      ogPassthrough: false,
    });
  });

  it.each([
    ['not an object', 'x'],
    ['no id', { ...LINK, id: 1 }],
    ['no domain', { ...LINK, domain: null }],
    ['no slug', { ...LINK, slug: undefined }],
    ['no shortUrl', { ...LINK, shortUrl: 2 }],
    ['no destination', { ...LINK, destination: null }],
    ['a bad title', { ...LINK, title: 3 }],
    ['a bad status', { ...LINK, status: '302' }],
    ['tags not an array', { ...LINK, tags: 'a' }],
    ['a tag that is not a string', { ...LINK, tags: ['a', 1] }],
    ['utm not an object', { ...LINK, utm: null }],
    ['a bad utm value', { ...LINK, utm: { ...LINK.utm, term: 1 } }],
    ['a bad startsAt', { ...LINK, startsAt: 1 }],
    ['a bad expiresAt', { ...LINK, expiresAt: false }],
    ['a bad expiredDestination', { ...LINK, expiredDestination: {} }],
    ['og not an object', { ...LINK, og: [] }],
    ['a bad og value', { ...LINK, og: { ...LINK.og, siteName: 1 } }],
    ['ogOverrides not an object', { ...LINK, ogOverrides: null }],
    ['a bad passthrough', { ...LINK, ogPassthrough: 'false' }],
  ])('refuses %s', (_name, value) => {
    expect(parseLink(value)).toBeNull();
  });
});

describe('parseEditor', () => {
  it('reads an open_link_editor result', () => {
    expect(parseEditor(opened(LINK))).toEqual({
      link: parseLink(LINK),
      prefill: { destination: null, domain: null },
      domains: DOMAINS,
    });
    expect(
      parseEditor(opened(null, { destination: 'https://x.example.net/', domain: 'aconn.me' })),
    ).toMatchObject({ link: null, prefill: { destination: 'https://x.example.net/', domain: 'aconn.me' } });
  });

  it.each([
    ['a bad link', opened({ ...LINK, id: 1 })],
    ['no link key', { prefill: { destination: null, domain: null }, domains: [] }],
    ['no prefill', { link: null, domains: [] }],
    ['a bad prefill destination', opened(null, { destination: 1, domain: null } as never)],
    ['a bad prefill domain', opened(null, { destination: null } as never)],
    ['domains not an array', { ...opened(), domains: 'aconn.me' }],
    ['a domain that is not a string', { ...opened(), domains: ['aconn.me', 2] }],
  ])('refuses %s', (_name, data) => {
    expect(parseEditor(data as Record<string, unknown>)).toBeNull();
  });
});

describe('createArgs and updateArgs', () => {
  const editing = (): EditorState => {
    const link = parseLink(LINK)!;
    return { ...initialState, loaded: true, mode: 'edit', link, form: formOf(link), tags: [...link.tags] };
  };

  it('fills the form from a link', () => {
    expect(formOf(parseLink(LINK)!)).toEqual({
      domain: 'aconn.me',
      slug: 'promo',
      destination: 'https://www.example.com/post',
      title: 'Old',
      status: '302',
      utm_source: '',
      utm_medium: 'email',
      utm_campaign: '',
      utm_term: '',
      utm_content: '',
      starts_at: '',
      expires_at: '2026-12-31T00:00:00.000Z',
      expired_destination: '',
      og_passthrough: 'false',
      og_title_override: '',
      og_description_override: '',
      og_image_override: '',
      og_site_name_override: '',
    });
  });

  it('sends every filled field on create, trimmed', () => {
    const state: EditorState = {
      ...initialState,
      loaded: true,
      form: {
        domain: 'aconn.me',
        slug: ' Promo ',
        destination: 'https://www.example.com/',
        title: 'T',
        status: '308',
        utm_source: 'news',
        utm_medium: '',
        starts_at: '2026-12-20T00:00:00Z',
        expires_at: '2026-12-31T00:00:00Z',
        expired_destination: 'https://www.example.com/gone',
        og_passthrough: 'true',
        og_title_override: 'OG',
        og_image_override: 'https://www.example.com/i.png',
        new_tag: 'ignored',
      },
      tags: ['x', 'y'],
    };
    expect(createArgs(state)).toEqual({
      domain: 'aconn.me',
      slug: 'Promo',
      destination: 'https://www.example.com/',
      title: 'T',
      status: 308,
      tags: ['x', 'y'],
      utm: { source: 'news' },
      startsAt: '2026-12-20T00:00:00Z',
      expiresAt: '2026-12-31T00:00:00Z',
      expiredDestination: 'https://www.example.com/gone',
      ogPassthrough: true,
      ogOverrides: { title: 'OG', image: 'https://www.example.com/i.png' },
    });
  });

  it('sends ogPassthrough false only when set', () => {
    const base = { ...initialState, loaded: true, form: { destination: 'https://www.example.com/' } };
    expect(createArgs(base)).toEqual({ destination: 'https://www.example.com/' });
    expect(createArgs({ ...base, form: { ...base.form, og_passthrough: 'false' } })).toEqual({
      destination: 'https://www.example.com/',
      ogPassthrough: false,
    });
  });

  it('sends only the changed fields on update', () => {
    const state = editing();
    expect(updateArgs(state)).toBeNull();
    state.form = {
      ...state.form,
      slug: 'Promo',
      status: '301',
      utm_medium: '',
      utm_term: 't',
      og_passthrough: 'true',
      og_description_override: 'D',
      expires_at: '',
      starts_at: ' 2026-12-20T00:00:00Z ',
    };
    expect(updateArgs(state)).toEqual({
      id: ID,
      slug: 'Promo',
      status: 301,
      utm: { medium: null, term: 't' },
      startsAt: '2026-12-20T00:00:00Z',
      expiresAt: null,
      ogPassthrough: true,
      ogOverrides: { description: 'D' },
    });
  });

  it('clears an override as null and skips an unset status or passthrough', () => {
    const state = editing();
    state.link = { ...state.link!, ogOverrides: { ...EMPTY_OG, title: 'Mine' } };
    state.form = { ...formOf(state.link), og_title_override: ' ', status: '', og_passthrough: '' };
    expect(updateArgs(state)).toEqual({ id: ID, ogOverrides: { title: null } });
  });

  it('leaves an untouched stored value with surrounding spaces alone', () => {
    const state = editing();
    state.link = { ...state.link!, title: ' Old ', ogOverrides: { ...EMPTY_OG, title: ' ' } };
    state.form = formOf(state.link);
    expect(updateArgs(state)).toBeNull();
    state.form = { ...state.form, utm_source: 'x' };
    expect(updateArgs(state)).toEqual({ id: ID, utm: { source: 'x' } });
    state.form = { ...state.form, title: ' New ' };
    expect(updateArgs(state)).toEqual({ id: ID, title: 'New', utm: { source: 'x' } });
  });

  it('sends a required field emptied as an empty string', () => {
    const state = editing();
    state.form = { ...state.form, slug: '' };
    expect(updateArgs(state)).toEqual({ id: ID, slug: '' });
  });

  it('sends the tags only when the set changed', () => {
    const state = editing();
    expect(updateArgs({ ...state, tags: ['a'] })).toBeNull();
    expect(updateArgs({ ...state, tags: [] })).toEqual({ id: ID, tags: [] });
    const two = { ...state, link: { ...state.link!, tags: ['a', 'b'] }, tags: ['b', 'a'] };
    expect(updateArgs(two)).toBeNull();
    expect(updateArgs({ ...two, tags: ['b', 'c'] })).toEqual({ id: ID, tags: ['b', 'c'] });
  });

  it('has nothing to update without a link', () => {
    expect(updateArgs({ ...initialState, mode: 'edit' })).toBeNull();
  });
});

describe('withPreview', () => {
  it.each([
    ['og not an object', previewData({ og: 'x' })],
    ['a bad og value', previewData({ og: { ...EMPTY_OG, title: 1 } })],
    ['a bad failure', previewData({ failure: 1 })],
    ['image not an object', previewData({ image: 'x' })],
    ['a bad dataUrl', previewData({ image: { url: 'u', dataUrl: 1 } })],
  ])('shows an unexpected result for %s', (_name, data) => {
    expect(withPreview(initialState, ok(data)).preview).toEqual({
      status: 'error',
      og: null,
      imageDataUrl: null,
      failure: UNEXPECTED,
    });
  });
});

describe('link editor view', () => {
  it('waits for the link', () => {
    mountView(document, fakeBridge(), linkEditorView);
    expect(app().textContent).toContain('Waiting for the link.');
  });

  it('lists the domains in create mode, with Default status and passthrough', async () => {
    const { bridge } = await shown();
    expect(app().querySelector('h1')?.textContent).toBe('New link');
    expect(optionsOf('domain')).toEqual(['', 'aconn.me', 'links.example.com']);
    expect(field('domain').value).toBe('');
    expect(optionsOf('status')).toEqual(['', '301', '302', '307', '308']);
    expect(field('status').value).toBe('');
    expect(optionsOf('og_passthrough')).toEqual(['', 'true', 'false']);
    expect(field('og_passthrough').value).toBe('');
    expect(app().textContent).toContain('Press Preview to see the OpenGraph card.');
    expect(bridge.callTool).not.toHaveBeenCalled();
  });

  it('prefills the destination and domain, keeping a domain not in the list', async () => {
    await shown(opened(null, { destination: 'https://www.example.com/x', domain: 'other.example.net' }));
    expect(field('destination').value).toBe('https://www.example.com/x');
    expect(selectedOf('domain')).toBe('other.example.net');
    expect(optionsOf('domain')).toEqual(['', 'aconn.me', 'links.example.com', 'other.example.net']);
  });

  it('creates a link from three fields, then switches to edit mode', async () => {
    const saved = { ...LINK, slug: 'x1', shortUrl: 'https://aconn.me/x1', title: 'T', tags: [] };
    const { bridge, view } = await shown(opened(), () => ok({ link: saved }));
    type('domain', 'aconn.me');
    type('destination', 'https://www.example.com/');
    type('title', 'T');
    button('Save').click();
    await flush();
    expect(bridge.callTool).toHaveBeenCalledTimes(1);
    expect(bridge.callTool).toHaveBeenCalledWith('create_link', {
      domain: 'aconn.me',
      destination: 'https://www.example.com/',
      title: 'T',
    });
    expect(app().textContent).toContain('Saved https://aconn.me/x1');
    expect(app().querySelector('h1')?.textContent).toBe('Edit https://aconn.me/x1');
    expect(view.state().mode).toBe('edit');
    expect(field('title').value).toBe('T');
    expect(optionsOf('status')).toEqual(['301', '302', '307', '308']);
    expect(optionsOf('og_passthrough')).toEqual(['true', 'false']);
  });

  it('reads the form on Save even without input events', async () => {
    const { bridge } = await shown(opened(), () => ok({ link: LINK }));
    field('domain').value = 'aconn.me';
    field('destination').value = 'https://www.example.com/';
    button('Save').click();
    await flush();
    expect(bridge.callTool).toHaveBeenCalledWith('create_link', {
      domain: 'aconn.me',
      destination: 'https://www.example.com/',
    });
  });

  it('sends a status and passthrough the user set', async () => {
    const { bridge } = await shown(opened(), () => ok({ link: LINK }));
    type('destination', 'https://www.example.com/');
    type('status', '307');
    type('og_passthrough', 'false');
    button('Save').click();
    await flush();
    expect(bridge.callTool).toHaveBeenCalledWith('create_link', {
      destination: 'https://www.example.com/',
      status: 307,
      ogPassthrough: false,
    });
  });

  it('asks for a destination before creating', async () => {
    const { bridge } = await shown();
    type('title', 'Typed');
    button('Save').click();
    await flush();
    expect(bridge.callTool).not.toHaveBeenCalled();
    expect(app().querySelector('.error')?.textContent).toBe('Enter the destination URL.');
    expect(field('title').value).toBe('Typed');
  });

  it('updates only the changed title', async () => {
    const { bridge } = await shown(opened(LINK), () =>
      ok({ link: { ...LINK, title: 'New' }, changed: ['title'] }),
    );
    expect(app().querySelector('h1')?.textContent).toBe('Edit https://aconn.me/promo');
    expect(selectedOf('domain')).toBe('aconn.me');
    expect(selectedOf('status')).toBe('302');
    expect(selectedOf('og_passthrough')).toBe('false');
    type('title', 'New');
    button('Save').click();
    await flush();
    expect(bridge.callTool).toHaveBeenCalledWith('update_link', { id: ID, title: 'New' });
    expect(app().textContent).toContain('Saved https://aconn.me/promo');
    expect(field('title').value).toBe('New');
  });

  it('clears expires_at as null', async () => {
    const { bridge } = await shown(opened(LINK), () => ok({ link: { ...LINK, expiresAt: null } }));
    expect(field('expires_at').value).toBe('2026-12-31T00:00:00.000Z');
    type('expires_at', '');
    button('Save').click();
    await flush();
    expect(bridge.callTool).toHaveBeenCalledWith('update_link', { id: ID, expiresAt: null });
  });

  it('adds a tag', async () => {
    const { bridge } = await shown(opened(LINK), () => ok({ link: { ...LINK, tags: ['a', 'b'] } }));
    type('new_tag', ' b ');
    button('Add tag').click();
    await flush();
    expect(field('new_tag').value).toBe('');
    expect([...app().querySelectorAll('li.tag')].map((li) => li.firstChild?.textContent?.trim())).toEqual(['a', 'b']);
    button('Save').click();
    await flush();
    expect(bridge.callTool).toHaveBeenCalledWith('update_link', { id: ID, tags: ['a', 'b'] });
  });

  it('removes a tag', async () => {
    const { bridge } = await shown(opened(LINK), () => ok({ link: { ...LINK, tags: [] } }));
    (app().querySelector('button[data-tag="a"]') as HTMLButtonElement).click();
    await flush();
    expect(app().querySelectorAll('li.tag')).toHaveLength(0);
    expect(app().textContent).toContain('No tags.');
    button('Save').click();
    await flush();
    expect(bridge.callTool).toHaveBeenCalledWith('update_link', { id: ID, tags: [] });
  });

  it('skips an empty or duplicate tag and stops at 20', async () => {
    const { view } = await shown(opened(LINK));
    type('new_tag', '  ');
    button('Add tag').click();
    type('new_tag', 'a');
    button('Add tag').click();
    await flush();
    expect(view.state().tags).toEqual(['a']);
    expect(field('new_tag').value).toBe('');
    for (let i = 1; i < 20; i++) {
      type('new_tag', `t${i}`);
      button('Add tag').click();
    }
    await flush();
    expect(view.state().tags).toHaveLength(20);
    type('new_tag', 'extra');
    button('Add tag').click();
    await flush();
    expect(view.state().tags).toHaveLength(20);
    expect(app().querySelector('.error')?.textContent).toBe('A link has at most 20 tags.');
    expect(field('new_tag').value).toBe('extra');
  });

  it('updates only the changed utm key', async () => {
    const { bridge } = await shown(opened(LINK), () => ok({ link: LINK }));
    type('utm_source', 'x');
    button('Save').click();
    await flush();
    expect(bridge.callTool).toHaveBeenCalledWith('update_link', { id: ID, utm: { source: 'x' } });
  });

  it('sends only the touched utm key for a title stored with spaces', async () => {
    const spaced = { ...LINK, title: ' Old ' };
    const { bridge } = await shown(opened(spaced), () => ok({ link: spaced }));
    type('utm_source', 'x');
    button('Save').click();
    await flush();
    expect(bridge.callTool).toHaveBeenCalledWith('update_link', { id: ID, utm: { source: 'x' } });
  });

  it('previews the new image after a save that changed the image override', async () => {
    const saved = { ...LINK, ogOverrides: { ...EMPTY_OG, image: 'https://www.example.com/new.png' } };
    const { bridge } = await shown(opened(LINK), (name) =>
      name === 'update_link'
        ? ok({ link: saved })
        : ok({ og: null, failure: null, image: { url: 'u', dataUrl: PNG_URL }, imageFailure: null }),
    );
    expect(app().querySelector('.og-card img')).toBeNull();
    type('og_image_override', 'https://www.example.com/new.png');
    button('Save').click();
    await flush();
    expect(bridge.callTool.mock.calls).toEqual([
      ['update_link', { id: ID, ogOverrides: { image: 'https://www.example.com/new.png' } }],
      ['preview_open_graph', { image: 'https://www.example.com/new.png' }],
    ]);
    expect(app().querySelector('.og-card img')?.getAttribute('src')).toBe(PNG_URL);
  });

  it('resets a shown preview after a save that changed the destination', async () => {
    const saved = { ...LINK, destination: 'https://www.example.com/next' };
    const { bridge, view } = await shown(opened(LINK), (name) =>
      name === 'update_link' ? ok({ link: saved }) : ok(previewData()),
    );
    button('Preview').click();
    await flush();
    expect(view.state().preview.status).toBe('ready');
    type('destination', 'https://www.example.com/next');
    button('Save').click();
    await flush();
    // the saved link has no image, so the preview stays idle and the
    // card shows the link's stored values
    expect(view.state().preview.status).toBe('idle');
    expect(bridge.callTool).toHaveBeenCalledTimes(2);
    expect(app().querySelector('.og-title')?.textContent).toBe('Fetched');
  });

  it('keeps a shown preview after a save that changed neither', async () => {
    const { view } = await shown(opened(LINK), (name) =>
      name === 'update_link' ? ok({ link: { ...LINK, title: 'New' } }) : ok(previewData()),
    );
    button('Preview').click();
    await flush();
    type('title', 'New');
    button('Save').click();
    await flush();
    expect(view.state().preview.status).toBe('ready');
  });

  it('keeps focus and the caret in a field while a preview answers', async () => {
    let finish: (outcome: ToolOutcome) => void = () => {};
    const withImage = { ...LINK, og: { ...LINK.og, image: 'https://www.example.com/stored.png' } };
    const bridge = fakeBridge();
    bridge.callTool.mockImplementation(
      () => new Promise<ToolOutcome>((resolve) => {
        finish = resolve;
      }),
    );
    mountView(document, bridge, linkEditorView);
    await flush();
    bridge.emitResult(ok(opened(withImage)));
    await flush();
    const title = field('title') as HTMLInputElement;
    title.focus();
    type('title', 'Old title');
    title.setSelectionRange(3, 3);
    finish(ok({ og: null, failure: null, image: { url: 'u', dataUrl: PNG_URL }, imageFailure: null }));
    await flush();
    const after = field('title') as HTMLInputElement;
    expect(after).not.toBe(title);
    expect(document.activeElement).toBe(after);
    expect(after.value).toBe('Old title');
    expect([after.selectionStart, after.selectionEnd]).toEqual([3, 3]);
    expect(app().querySelector('.og-card img')?.getAttribute('src')).toBe(PNG_URL);
  });

  it('says No changes. and calls nothing when nothing changed', async () => {
    const { bridge } = await shown(opened(LINK));
    button('Save').click();
    await flush();
    expect(bridge.callTool).not.toHaveBeenCalled();
    expect(app().textContent).toContain('No changes.');
  });

  it('shows a tool error and keeps what was typed', async () => {
    const { bridge } = await shown(opened(LINK), () =>
      failed('slug_taken', 'The slug Promo is taken on aconn.me.'),
    );
    type('slug', 'Promo');
    type('title', 'Kept');
    button('Save').click();
    await flush();
    expect(bridge.callTool).toHaveBeenCalledWith('update_link', { id: ID, slug: 'Promo', title: 'Kept' });
    expect(app().querySelector('.error')?.textContent).toBe(
      'slug_taken: The slug Promo is taken on aconn.me.',
    );
    expect(field('slug').value).toBe('Promo');
    expect(field('title').value).toBe('Kept');
    expect(button('Save').disabled).toBe(false);
  });

  it('shows an unexpected save result', async () => {
    await shown(opened(LINK), () => ok({ link: { id: 1 } }));
    type('title', 'New');
    button('Save').click();
    await flush();
    expect(app().querySelector('.error')?.textContent).toBe(UNEXPECTED);
    expect(field('title').value).toBe('New');
  });

  it('disables Save while a save is in flight', async () => {
    let finish: (outcome: ToolOutcome) => void = () => {};
    const { bridge, view } = await shown(opened(LINK));
    bridge.callTool.mockImplementation(
      () => new Promise<ToolOutcome>((resolve) => {
        finish = resolve;
      }),
    );
    type('title', 'New');
    button('Save').click();
    await flush();
    const saving = button('Saving…');
    expect(saving.disabled).toBe(true);
    expect((app().querySelector('fieldset') as HTMLFieldSetElement).disabled).toBe(true);
    saving.click();
    expect(view.state().saving).toBe(true);
    await linkEditorView.actions.save!({
      state: view.state(),
      element: app(),
      form: {},
      bridge,
      set: () => {
        throw new Error('no set expected');
      },
    });
    await flush();
    expect(bridge.callTool).toHaveBeenCalledTimes(1);
    finish(ok({ link: { ...LINK, title: 'New' } }));
    await flush();
    expect(button('Save').disabled).toBe(false);
  });

  it('previews the destination and renders the card', async () => {
    const { bridge } = await shown(opened(), () => ok(previewData()));
    type('destination', 'https://www.example.com/');
    button('Preview').click();
    await flush();
    expect(bridge.callTool).toHaveBeenCalledWith('preview_open_graph', {
      destination: 'https://www.example.com/',
    });
    expect(app().querySelector('.og-title')?.textContent).toBe('Card title');
    expect(app().querySelector('.og-description')?.textContent).toBe('Card text');
    expect(app().querySelector('.og-site')?.textContent).toBe('Site');
    const img = app().querySelector('.og-card img') as HTMLImageElement;
    expect(img.getAttribute('src')).toBe(PNG_URL);
    expect(img.getAttribute('width')).toBe('240');
    expect(img.getAttribute('height')).toBe('126');
  });

  it('previews with the image override, which wins with the title override', async () => {
    const { bridge } = await shown(opened(), () => ok(previewData()));
    type('destination', 'https://www.example.com/');
    type('og_image_override', 'https://www.example.com/mine.png');
    type('og_title_override', 'Mine');
    button('Preview').click();
    await flush();
    expect(bridge.callTool).toHaveBeenCalledWith('preview_open_graph', {
      destination: 'https://www.example.com/',
      image: 'https://www.example.com/mine.png',
    });
    expect(app().querySelector('.og-title')?.textContent).toBe('Mine');
  });

  it('falls back to the link title and shows no image placeholder', async () => {
    await shown(opened(), () =>
      ok(previewData({ og: EMPTY_OG, image: null, imageFailure: 'not_image' })),
    );
    type('destination', 'https://www.example.com/');
    type('title', 'Link title');
    button('Preview').click();
    await flush();
    expect(app().querySelector('.og-title')?.textContent).toBe('Link title');
    expect(app().querySelector('.og-card img')).toBeNull();
    expect(app().querySelector('.og-none')?.textContent).toBe('No image');
  });

  it('says (no title) when there is none', async () => {
    await shown(opened(), () => ok(previewData({ og: EMPTY_OG, image: null })));
    type('destination', 'https://www.example.com/');
    button('Preview').click();
    await flush();
    expect(app().querySelector('.og-title')?.textContent).toBe('(no title)');
  });

  it('shows the card of an image-only answer in create mode', async () => {
    await shown(opened(), () => ok(previewData({ og: null })));
    type('destination', 'https://www.example.com/');
    button('Preview').click();
    await flush();
    expect(app().querySelector('.og-title')?.textContent).toBe('(no title)');
    expect(app().querySelector('.og-card img')?.getAttribute('src')).toBe(PNG_URL);
  });

  it('renders no <img> for a dataUrl that is not an image data URL', async () => {
    await shown(opened(), () =>
      ok(previewData({ image: { url: 'u', dataUrl: 'https://www.example.com/c.png' } })),
    );
    type('destination', 'https://www.example.com/');
    button('Preview').click();
    await flush();
    expect(app().querySelector('img')).toBeNull();
    expect(app().querySelector('[src]')).toBeNull();
  });

  it('shows a page fetch failure', async () => {
    await shown(opened(), () => ok(previewData({ og: EMPTY_OG, failure: 'timeout', image: null })));
    type('destination', 'https://www.example.com/');
    button('Preview').click();
    await flush();
    expect(app().textContent).toContain('No preview: timeout');
    expect(app().querySelector('.og-card')).toBeNull();
  });

  it('shows a failed preview call', async () => {
    await shown(opened(), () => failed('invalid_request', 'Input validation error: destination'));
    type('destination', 'not a url');
    button('Preview').click();
    await flush();
    expect(app().textContent).toContain('No preview: Input validation error: destination');
  });

  it('shows Loading while the preview runs, and ignores a second Preview', async () => {
    let finish: (outcome: ToolOutcome) => void = () => {};
    const { bridge } = await shown();
    bridge.callTool.mockImplementation(
      () => new Promise<ToolOutcome>((resolve) => {
        finish = resolve;
      }),
    );
    type('destination', 'https://www.example.com/');
    button('Preview').click();
    await flush();
    expect(app().textContent).toContain('Loading the preview…');
    button('Preview').click();
    await flush();
    expect(bridge.callTool).toHaveBeenCalledTimes(1);
    type('title', 'Typed meanwhile');
    finish(ok(previewData()));
    await flush();
    expect(app().querySelector('.og-title')?.textContent).toBe('Card title');
    expect(field('title').value).toBe('Typed meanwhile');
    expect(field('destination').value).toBe('https://www.example.com/');
  });

  it('asks for a destination before a preview', async () => {
    const { bridge } = await shown();
    button('Preview').click();
    await flush();
    expect(bridge.callTool).not.toHaveBeenCalled();
    expect(app().querySelector('.error')?.textContent).toBe('Enter the destination URL to preview.');
  });

  it('escapes hostile OpenGraph and link text', async () => {
    const hostile = '<script>alert(1)</script><img src=x onerror=alert(2)> & "q"';
    await shown(
      opened({ ...LINK, title: hostile, tags: [hostile], og: { ...LINK.og, title: null } }),
      () =>
        ok(previewData({ og: { title: hostile, description: hostile, image: null, siteName: hostile } })),
    );
    expect(app().querySelector('li.tag')?.firstChild?.textContent?.trim()).toBe(hostile);
    expect(field('title').value).toBe(hostile);
    button('Preview').click();
    await flush();
    expect(app().querySelector('.og-title')?.textContent).toBe(hostile);
    expect(app().querySelector('.og-description')?.textContent).toBe(hostile);
    expect(app().querySelector('script')).toBeNull();
    expect(app().querySelectorAll('img')).toHaveLength(1);
    expect(app().querySelector('img')?.getAttribute('src')).toBe(PNG_URL);
    expect(app().querySelector('[onerror]')).toBeNull();
  });

  it('previews a stored image once on open in edit mode, with { image } only', async () => {
    const withImage = { ...LINK, og: { ...LINK.og, image: 'https://www.example.com/stored.png' } };
    const { bridge } = await shown(opened(withImage), () =>
      ok({ og: null, failure: null, image: { url: 'u', dataUrl: PNG_URL }, imageFailure: null }),
    );
    expect(bridge.callTool).toHaveBeenCalledTimes(1);
    expect(bridge.callTool).toHaveBeenCalledWith('preview_open_graph', {
      image: 'https://www.example.com/stored.png',
    });
    expect(app().querySelector('.og-title')?.textContent).toBe('Fetched');
    expect(app().querySelector('.og-description')?.textContent).toBe('Fetched text');
    expect(app().querySelector('.og-site')?.textContent).toBe('Example');
    expect(app().querySelector('.og-card img')?.getAttribute('src')).toBe(PNG_URL);
  });

  it('previews the override image over the fetched one', async () => {
    const withImages = {
      ...LINK,
      og: { ...LINK.og, image: 'https://www.example.com/stored.png' },
      ogOverrides: { ...EMPTY_OG, image: 'https://www.example.com/override.png' },
    };
    const { bridge } = await shown(opened(withImages), () => ok(previewData({ og: null })));
    expect(bridge.callTool).toHaveBeenCalledWith('preview_open_graph', {
      image: 'https://www.example.com/override.png',
    });
  });

  it('shows the stored card without a call when the link has no image', async () => {
    const { bridge } = await shown(opened(LINK));
    expect(bridge.callTool).not.toHaveBeenCalled();
    expect(app().querySelector('.og-title')?.textContent).toBe('Fetched');
    expect(app().querySelector('.og-none')).not.toBeNull();
  });

  it('keeps typed input when the same result arrives again', async () => {
    const { bridge, view } = await shown(opened(LINK));
    type('title', 'Typing');
    bridge.emitResult(ok({ ...opened(LINK), domains: ['aconn.me', 'new.example.net'] }));
    await flush();
    expect(field('title').value).toBe('Typing');
    expect(view.state().domains).toEqual(['aconn.me', 'new.example.net']);
    expect(bridge.callTool).not.toHaveBeenCalled();
  });

  it('keeps the saved link when the create result arrives again', async () => {
    const { bridge } = await shown(opened(), () => ok({ link: LINK }));
    type('destination', 'https://www.example.com/post');
    button('Save').click();
    await flush();
    bridge.emitResult(ok(opened()));
    await flush();
    expect(app().querySelector('h1')?.textContent).toBe('Edit https://aconn.me/promo');
  });

  it('opens another link in place of the shown one', async () => {
    const { bridge } = await shown(opened(LINK));
    bridge.emitResult(ok(opened()));
    await flush();
    expect(app().querySelector('h1')?.textContent).toBe('New link');
  });

  it('shows an error result before the link, and keeps the form after', async () => {
    const bridge = fakeBridge();
    mountView(document, bridge, linkEditorView);
    await flush();
    bridge.emitResult(failed('not_found', 'No such link.'));
    expect(app().querySelector('.error')?.textContent).toBe('No such link.');
    expect(app().querySelector('form')).toBeNull();
    bridge.emitResult(ok({ nope: true }));
    expect(app().querySelector('.error')?.textContent).toBe(UNEXPECTED);
    bridge.emitResult(ok(opened(LINK)));
    type('title', 'Kept');
    bridge.emitResult(failed('internal_error', 'Something went wrong.'));
    expect(app().querySelector('.error')?.textContent).toBe('Something went wrong.');
    expect(field('title').value).toBe('Kept');
  });

  it('runs nothing before the link is shown', async () => {
    const bridge = fakeBridge();
    const view = mountView(document, bridge, linkEditorView);
    const set = () => {
      throw new Error('no set expected');
    };
    for (const name of ['save', 'preview']) {
      await linkEditorView.actions[name]!({ state: view.state(), element: app(), form: {}, bridge, set });
    }
    expect(bridge.callTool).not.toHaveBeenCalled();
  });

  it('ignores input to a field it does not know', async () => {
    const { view } = await shown();
    const before = view.state();
    expect(linkEditorView.fieldInput!(before, 'other', 'x')).toBe(before);
  });

  it('gives every action button type="button"', async () => {
    await shown(opened(LINK));
    const buttons = [...app().querySelectorAll('button[data-action]')];
    expect(buttons.length).toBeGreaterThan(0);
    for (const b of buttons) expect(b.getAttribute('type')).toBe('button');
  });
});
