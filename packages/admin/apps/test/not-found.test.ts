import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolOutcome } from '../shared/bridge';
import { mountView } from '../shared/mount';
import { initialState, parseReport, rowKey, slugOf, type State } from '../not-found/model';
import { notFoundView } from '../not-found/view';
import { type FakeBridge, fakeBridge, flush } from './helpers/fake-bridge';

const UNEXPECTED = 'The tool returned an unexpected result.';

const ROW = {
  domain: 'aconn.me',
  path: 'Promo',
  hits: 12,
  lastSeen: '2026-12-12',
  lastReferrerHost: 'www.example.com',
};

function report(paths: unknown[] = [ROW]): Record<string, unknown> {
  return { from: '2026-11-14', to: '2026-12-13', paths };
}

function ok(data: Record<string, unknown>): ToolOutcome {
  return { ok: true, data };
}

const app = (): HTMLElement => document.getElementById('app') as HTMLElement;

// Mounts the view and delivers one not_found_report result.
async function shown(data: Record<string, unknown> = report()): Promise<{
  bridge: FakeBridge;
  view: { state(): State };
}> {
  const bridge = fakeBridge();
  const view = mountView(document, bridge, notFoundView);
  await flush();
  bridge.emitResult(ok(data));
  return { bridge, view };
}

function button(label: string, root: ParentNode = app()): HTMLButtonElement {
  const found = [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === label);
  if (!found) throw new Error(`no ${label} button`);
  return found;
}

// Opens the create form of the only row with a Create link button and
// types a destination.
async function openForm(destination = 'https://www.example.com/x'): Promise<HTMLFormElement> {
  button('Create link').click();
  await flush();
  const form = app().querySelector('form[data-action="create"]') as HTMLFormElement;
  (form.querySelector('input[name="destination"]') as HTMLInputElement).value = destination;
  return form;
}

beforeEach(() => {
  document.body.innerHTML = '<main id="app"></main>';
});

describe('parseReport', () => {
  it('reads a not_found_report result', () => {
    const row2 = { ...ROW, path: '/old', lastReferrerHost: null };
    expect(parseReport(report([ROW, row2]))).toEqual({
      from: '2026-11-14',
      to: '2026-12-13',
      paths: [ROW, row2],
    });
  });

  it.each([
    ['no from', { to: '2026-12-13', paths: [] }],
    ['no to', { from: '2026-11-14', paths: [] }],
    ['paths not an array', { from: '2026-11-14', to: '2026-12-13', paths: {} }],
    ['a row that is not an object', report([ROW, 'x'])],
    ['a row without a domain', report([{ ...ROW, domain: 1 }])],
    ['a row without a path', report([{ ...ROW, path: null }])],
    ['a row with non-numeric hits', report([{ ...ROW, hits: '12' }])],
    ['a row without lastSeen', report([{ ...ROW, lastSeen: undefined }])],
    ['a row with a non-string referrer', report([{ ...ROW, lastReferrerHost: 3 }])],
    [
      'a row without a referrer key',
      report([{ domain: 'a.example.net', path: 'x', hits: 1, lastSeen: '2026-12-12' }]),
    ],
  ])('drops the whole report for %s', (_name, data) => {
    expect(parseReport(data as Record<string, unknown>)).toBeNull();
  });
});

describe('slugOf', () => {
  it.each([
    ['Promo', 'Promo'],
    ['/Promo', 'Promo'],
    ['a.b~c_d-e', 'a.b~c_d-e'],
  ])('reads %s as the slug %s', (path, slug) => {
    expect(slugOf(path)).toBe(slug);
  });

  it.each(['', '/', '//Promo', '/a/b', '.hidden', '<img src=x onerror=alert(1)>', 'a b'])(
    'finds no slug in %j',
    (path) => {
      expect(slugOf(path)).toBeNull();
    },
  );
});

describe('rowKey', () => {
  it('keys a row by domain and path, case kept', () => {
    expect(rowKey(ROW)).toBe('aconn.me\nPromo');
    expect(rowKey({ ...ROW, path: 'promo' })).not.toBe(rowKey(ROW));
  });
});

describe('not-found view', () => {
  it('waits for the report', () => {
    mountView(document, fakeBridge(), notFoundView);
    expect(app().textContent).toContain('Waiting for the report.');
  });

  it('renders a row per path', async () => {
    const other = {
      domain: 'links.example.com',
      path: '/old',
      hits: 3,
      lastSeen: '2026-12-12',
      lastReferrerHost: null,
    };
    await shown(report([ROW, other]));
    expect(app().querySelector('h1')?.textContent).toBe(
      'Not-found paths, 2026-11-14 to 2026-12-13',
    );
    const headers = [...app().querySelectorAll('thead th')].map((th) => th.textContent);
    expect(headers.slice(0, 5)).toEqual(['Domain', 'Path', 'Hits', 'Last seen', 'Referrer']);
    const rows = [...app().querySelectorAll('tbody tr')].map((tr) =>
      [...tr.querySelectorAll('td')].map((td) => td.textContent?.trim()),
    );
    expect(rows).toEqual([
      ['aconn.me', 'Promo', '12', '2026-12-12', 'www.example.com', 'Create link'],
      ['links.example.com', '/old', '3', '2026-12-12', '—', 'Create link'],
    ]);
  });

  it('shows an empty report as one line', async () => {
    await shown(report([]));
    expect(app().querySelector('table')).toBeNull();
    expect(app().textContent?.trim()).toBe('No not-found paths from 2026-11-14 to 2026-12-13.');
  });

  it('renders hostile paths and referrers as text', async () => {
    const hostile = '<img src=x onerror=alert(1)>';
    const referrer = '"><img src=y onerror=alert(2)> & \'x\'';
    await shown(report([{ ...ROW, path: hostile, lastReferrerHost: referrer }]));
    expect(app().querySelector('img')).toBeNull();
    const cells = [...app().querySelectorAll('tbody td')].map((td) => td.textContent?.trim());
    expect(cells).toEqual(['aconn.me', hostile, '12', '2026-12-12', referrer, 'Not a valid slug']);
    expect(app().querySelector('tbody .muted')?.textContent).toBe('Not a valid slug');
    expect(app().querySelector('button')).toBeNull();
  });

  it('gives every action button type="button"', async () => {
    await shown();
    await openForm();
    for (const el of app().querySelectorAll('button[data-action]')) {
      expect(el.getAttribute('type')).toBe('button');
    }
    expect(app().querySelectorAll('button[data-action]').length).toBeGreaterThan(0);
  });

  it('opens a form for the path and creates the link, slug case kept', async () => {
    const { bridge } = await shown();
    bridge.callTool.mockResolvedValue(ok({ link: { shortUrl: 'https://aconn.me/Promo' } }));
    const form = await openForm();
    expect(form.textContent).toContain('Promo');
    const input = form.querySelector('input[name="destination"]') as HTMLInputElement;
    expect(input.type).toBe('url');
    expect(input.required).toBe(true);
    button('Save', form).click();
    await flush();
    expect(bridge.callTool).toHaveBeenCalledTimes(1);
    expect(bridge.callTool).toHaveBeenCalledWith('create_link', {
      domain: 'aconn.me',
      slug: 'Promo',
      destination: 'https://www.example.com/x',
    });
    expect(app().querySelector('form')).toBeNull();
    expect(app().querySelector('tbody td:last-child')?.textContent?.trim()).toBe(
      'Created https://aconn.me/Promo',
    );
  });

  it('saves on the Save click in a sandbox that blocks form submission', async () => {
    vi.spyOn(HTMLFormElement.prototype, 'requestSubmit').mockImplementation(() => {});
    const { bridge } = await shown();
    bridge.callTool.mockResolvedValue(ok({ link: { shortUrl: 'https://aconn.me/Promo' } }));
    button('Save', await openForm()).click();
    await flush();
    expect(bridge.callTool).toHaveBeenCalledTimes(1);
    expect(app().textContent).toContain('Created https://aconn.me/Promo');
  });

  it('does not save an empty required destination on the Save click', async () => {
    const { bridge } = await shown();
    button('Save', await openForm('')).click();
    await flush();
    expect(bridge.callTool).not.toHaveBeenCalled();
    expect(app().querySelector('form')).not.toBeNull();
  });

  it('keeps a created link when the same report arrives again', async () => {
    const { bridge, view } = await shown(report([ROW, { ...ROW, path: 'other' }]));
    bridge.callTool.mockResolvedValue(ok({ link: { shortUrl: 'https://aconn.me/Promo' } }));
    button('Save', await openForm()).click();
    await flush();
    bridge.emitResult(ok(report([ROW, { ...ROW, path: 'other' }])));
    expect(view.state().created).toEqual({ 'aconn.me\nPromo': 'https://aconn.me/Promo' });
    expect(app().textContent).toContain('Created https://aconn.me/Promo');
    bridge.emitResult(ok(report([{ ...ROW, path: 'other' }])));
    expect(view.state().created).toEqual({});
  });

  it('creates the slug without the leading slash of a path', async () => {
    const { bridge } = await shown(report([{ ...ROW, path: '/Promo' }]));
    bridge.callTool.mockResolvedValue(ok({ link: { shortUrl: 'https://aconn.me/Promo' } }));
    const form = await openForm();
    button('Save', form).click();
    await flush();
    expect(bridge.callTool).toHaveBeenCalledWith('create_link', {
      domain: 'aconn.me',
      slug: 'Promo',
      destination: 'https://www.example.com/x',
    });
  });

  it('keeps Promo and promo apart', async () => {
    const { bridge } = await shown(report([ROW, { ...ROW, path: 'promo' }]));
    bridge.callTool.mockResolvedValue(ok({ link: { shortUrl: 'https://aconn.me/promo' } }));
    (app().querySelectorAll('button[data-action="start"]')[1] as HTMLButtonElement).click();
    await flush();
    const form = app().querySelector('form') as HTMLFormElement;
    (form.querySelector('input') as HTMLInputElement).value = 'https://www.example.com/y';
    button('Save', form).click();
    await flush();
    expect(bridge.callTool).toHaveBeenCalledWith('create_link', {
      domain: 'aconn.me',
      slug: 'promo',
      destination: 'https://www.example.com/y',
    });
    const actions = [...app().querySelectorAll('tbody tr')].map((tr) =>
      tr.querySelector('td:last-child')?.textContent?.trim(),
    );
    expect(actions).toEqual(['Create link', 'Created https://aconn.me/promo']);
  });

  it('shows a refused create in the form and keeps the destination', async () => {
    const { bridge } = await shown();
    bridge.callTool.mockResolvedValue({
      ok: false,
      code: 'slug_taken',
      message: 'Promo is already a link on aconn.me.',
    });
    button('Save', await openForm()).click();
    await flush();
    const form = app().querySelector('form[data-action="create"]') as HTMLFormElement;
    expect(form.querySelector('.error')?.textContent).toBe('Promo is already a link on aconn.me.');
    expect((form.querySelector('input') as HTMLInputElement).value).toBe(
      'https://www.example.com/x',
    );
  });

  it.each([
    ['a link without a shortUrl', { link: { id: 'x' } }],
    ['no link', {}],
  ])('shows an unexpected create result in the form: %s', async (_name, data) => {
    const { bridge } = await shown();
    bridge.callTool.mockResolvedValue(ok(data));
    button('Save', await openForm()).click();
    await flush();
    expect(app().querySelector('form .error')?.textContent).toBe(UNEXPECTED);
  });

  it('asks for a destination before calling the tool', async () => {
    const { bridge } = await shown();
    const form = await openForm('  ');
    form.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true }));
    await flush();
    expect(bridge.callTool).not.toHaveBeenCalled();
    expect(app().querySelector('form .error')?.textContent).toBe('Enter the destination URL.');
  });

  it('saves once while a create is in flight, without Cancel or another form', async () => {
    const { bridge, view } = await shown(report([ROW, { ...ROW, path: 'other' }]));
    let answer: (outcome: ToolOutcome) => void = () => {};
    bridge.callTool.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const form = await openForm();
    form.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true }));
    await flush();
    const saving = app().querySelector('form') as HTMLFormElement;
    expect(button('Saving…', saving).disabled).toBe(true);
    expect(saving.querySelector('[data-action="cancel"]')).toBeNull();
    saving.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true }));
    button('Create link').click();
    await flush();
    expect(bridge.callTool).toHaveBeenCalledTimes(1);
    expect(view.state().creating?.key).toBe('aconn.me\nPromo');
    answer(ok({ link: { shortUrl: 'https://aconn.me/Promo' } }));
    await flush();
    expect(view.state().created).toEqual({ 'aconn.me\nPromo': 'https://aconn.me/Promo' });
  });

  it('drops a create answer that arrives after a new report', async () => {
    const { bridge, view } = await shown();
    let answer: (outcome: ToolOutcome) => void = () => {};
    bridge.callTool.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    button('Save', await openForm()).click();
    await flush();
    bridge.emitResult(ok(report([{ ...ROW, path: 'other' }])));
    answer(ok({ link: { shortUrl: 'https://aconn.me/Promo' } }));
    await flush();
    expect(view.state().created).toEqual({});
    expect(view.state().creating).toBeNull();
  });

  it('closes the form on Cancel', async () => {
    const { bridge } = await shown();
    await openForm();
    button('Cancel').click();
    await flush();
    expect(app().querySelector('form')).toBeNull();
    expect(button('Create link')).toBeTruthy();
    expect(bridge.callTool).not.toHaveBeenCalled();
  });

  it('ignores a create with no open form or a row that is gone', async () => {
    const { bridge } = await shown();
    const base: State = { ...initialState, status: 'ready', report: parseReport(report()) };
    const states: State[] = [
      base,
      { ...base, creating: { key: 'aconn.me\nGone', destination: '', error: null, saving: false } },
    ];
    for (const state of states) {
      let next: State | null = null;
      await notFoundView.actions.create?.({
        state,
        element: document.createElement('form'),
        form: { destination: 'https://www.example.com/x' },
        bridge,
        set: (s) => {
          next = s;
        },
      });
      expect(next).toBeNull();
    }
    expect(bridge.callTool).not.toHaveBeenCalled();
  });

  it('treats a form without a destination field as empty', async () => {
    const { bridge, view } = await shown();
    const creating = { key: 'aconn.me\nPromo', destination: '', error: null, saving: false };
    let next: State | null = null;
    await notFoundView.actions.create?.({
      state: { ...view.state(), creating },
      element: document.createElement('form'),
      form: {},
      bridge,
      set: (s) => {
        next = s;
      },
    });
    expect((next as State | null)?.creating?.error).toBe('Enter the destination URL.');
    expect(bridge.callTool).not.toHaveBeenCalled();
  });

  it('ignores a start button without a key', async () => {
    const { view } = await shown();
    const before = view.state();
    let next: State | null = null;
    notFoundView.actions.start?.({
      state: before,
      element: document.createElement('button'),
      form: {},
      bridge: fakeBridge(),
      set: (s) => {
        next = s;
      },
    });
    expect(next).toBeNull();
  });

  it('shows an unexpected result for bad or malformed data', async () => {
    const bridge = fakeBridge();
    mountView(document, bridge, notFoundView);
    await flush();
    bridge.emitResult({ ok: false, code: 'bad_result', message: UNEXPECTED });
    expect(app().querySelector('.error')?.textContent).toBe(UNEXPECTED);
    bridge.emitResult(ok(report()));
    expect(app().querySelector('.error')).toBeNull();
    bridge.emitResult(ok({ from: '2026-11-14' }));
    expect(app().querySelector('.error')?.textContent).toBe(UNEXPECTED);
  });

  it('shows the tool error of a failed report', async () => {
    const bridge = fakeBridge();
    mountView(document, bridge, notFoundView);
    await flush();
    bridge.emitResult({ ok: false, code: 'invalid_request', message: 'from must be before to.' });
    expect(app().querySelector('.error')?.textContent).toBe('from must be before to.');
  });
});
