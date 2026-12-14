import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { html } from '../shared/html';
import { type ActionContext, applyHostContext, mountView, startView, type ViewSpec } from '../shared/mount';
import { fakeBridge, flush } from './helpers/fake-bridge';
import { blockedRequests } from './no-network';

interface State {
  count: number;
  last: string;
  seen: string;
}

const INITIAL: State = { count: 0, last: '', seen: '' };

// A small view: a counter, the last tool outcome, a form, and actions
// that succeed, throw or reject.
function counterSpec(extra: Partial<ViewSpec<State>> = {}): ViewSpec<State> {
  return {
    initial: INITIAL,
    render: (s) => html`<p id="count">${s.count}</p>
      <p id="last">${s.last}</p>
      <p id="seen">${s.seen}</p>
      <button id="inc" type="button" data-action="inc"><span id="inc-label">+</span></button>
      <button id="ghost" type="button" data-action="nope">?</button>
      <button id="proto" type="button" data-action="constructor">c</button>
      <button id="boom" type="button" data-action="boom">!</button>
      <button id="reject" type="button" data-action="reject">!</button>
      <p id="plain">plain</p>
      <form id="form" data-action="save">
        <input name="title" value="T &amp; U">
        <input type="checkbox" name="off">
        <input type="checkbox" name="on" checked>
        <input type="file" name="upload">
        <input id="submit-input" type="submit" value="Go" data-action="inc">
        <button id="peek" type="button" data-action="peek">peek</button>
        <button id="submit">Save</button>
      </form>
      <form id="bare"><button id="bare-submit" data-action="inc">Go</button></form>
      <button id="typeless" data-action="inc">+</button>`,
    toolResult: (s, o) => ({ ...s, last: o.ok ? `ok:${String(o.data.n)}` : o.code }),
    actions: {
      inc: ({ state, set }) => set({ ...state, count: state.count + 1 }),
      save: ({ state, set, form, element }) =>
        set({ ...state, seen: `save:${element.id}:${JSON.stringify(form, Object.keys(form).sort())}` }),
      peek: ({ state, set, form, element }) =>
        set({ ...state, seen: `peek:${element.id}:${JSON.stringify(form, Object.keys(form).sort())}` }),
      boom: () => {
        throw new Error('boom');
      },
      reject: async ({ state, set }) => {
        set({ ...state, count: 100 });
        await Promise.resolve();
        throw new Error('later');
      },
    },
    ...extra,
  };
}

function text(id: string): string | null | undefined {
  return document.getElementById(id)?.textContent;
}

function click(id: string): void {
  (document.getElementById(id) as HTMLElement).click();
}

const ERROR_ACTION = '<p class="error">Something went wrong.</p>';

beforeEach(() => {
  document.body.innerHTML = '<div id="app"></div>';
});

afterEach(() => {
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.removeAttribute('style');
});

describe('mountView', () => {
  it('renders the initial state into #app', () => {
    const view = mountView(document, fakeBridge(), counterSpec());
    expect(text('count')).toBe('0');
    expect(document.getElementById('app')?.querySelector('#count')).not.toBeNull();
    expect(view.state()).toEqual(INITIAL);
  });

  it('adds #app when the document has none', () => {
    document.body.innerHTML = '';
    mountView(document, fakeBridge(), counterSpec());
    expect(document.querySelector('body > #app #count')?.textContent).toBe('0');
  });

  it('registers every bridge callback before connecting', async () => {
    const bridge = fakeBridge();
    bridge.connect.mockImplementation(() => {
      expect(bridge.onToolResult).toHaveBeenCalledTimes(1);
      expect(bridge.onToolInput).toHaveBeenCalledTimes(1);
      expect(bridge.onHostContext).toHaveBeenCalledTimes(1);
      return Promise.resolve({});
    });
    mountView(document, bridge, counterSpec());
    await flush();
    expect(bridge.connect).toHaveBeenCalledTimes(1);
  });

  it('re-renders on a tool result', async () => {
    const bridge = fakeBridge();
    const view = mountView(document, bridge, counterSpec());
    await flush();
    bridge.emitResult({ ok: true, data: { n: 5 } });
    expect(text('last')).toBe('ok:5');
    bridge.emitResult({ ok: false, code: 'cancelled', message: 'The tool call was cancelled.' });
    expect(text('last')).toBe('cancelled');
    expect(view.state().last).toBe('cancelled');
  });

  it('runs afterToolResult after each result, with the new state rendered', async () => {
    const bridge = fakeBridge();
    const seen: string[] = [];
    const after = vi.fn((ctx: ActionContext<State>) => {
      seen.push(`${ctx.state.last}|${text('last') ?? ''}|${ctx.element.id}`);
      expect(ctx.bridge).toBe(bridge);
      expect(ctx.form).toEqual({});
    });
    mountView(document, bridge, counterSpec({ afterToolResult: after }));
    await flush();
    bridge.emitResult({ ok: true, data: { n: 1 } });
    bridge.emitResult({ ok: true, data: { n: 2 } });
    await flush();
    expect(seen).toEqual(['ok:1|ok:1|app', 'ok:2|ok:2|app']);
  });

  it('lets afterToolResult set state, and shows an error when it rejects', async () => {
    const bridge = fakeBridge();
    mountView(
      document,
      bridge,
      counterSpec({
        afterToolResult: async ({ state, set }) => {
          set({ ...state, count: 7 });
          await Promise.resolve();
          if (state.last === 'bad_result') throw new Error('no');
        },
      }),
    );
    await flush();
    bridge.emitResult({ ok: true, data: { n: 1 } });
    await flush();
    expect(text('count')).toBe('7');
    expect(document.getElementById('app')?.innerHTML).not.toContain('Something went wrong.');
    bridge.emitResult({ ok: false, code: 'bad_result', message: 'x' });
    await flush();
    expect(document.getElementById('app')?.innerHTML.startsWith(ERROR_ACTION)).toBe(true);
  });

  it('applies tool input when the view handles it, and ignores it otherwise', async () => {
    const bridge = fakeBridge();
    const view = mountView(
      document,
      bridge,
      counterSpec({ toolInput: (s, args) => ({ ...s, seen: `input:${JSON.stringify(args)}` }) }),
    );
    await flush();
    bridge.emitInput({ id: 'x' });
    expect(text('seen')).toBe('input:{"id":"x"}');
    expect(view.state().seen).toBe('input:{"id":"x"}');

    document.body.innerHTML = '<div id="app"></div>';
    const other = fakeBridge();
    const plain = mountView(document, other, counterSpec());
    await flush();
    expect(() => other.emitInput({ id: 'x' })).not.toThrow();
    expect(plain.state()).toEqual(INITIAL);
  });

  it('runs a click action on the element or on a child of it', async () => {
    const view = mountView(document, fakeBridge(), counterSpec());
    await flush();
    click('inc');
    await flush();
    click('inc-label');
    await flush();
    expect(text('count')).toBe('2');
    expect(view.state().count).toBe(2);
  });

  it('runs a form-submit action with the form values, checkboxes as true/false', async () => {
    mountView(document, fakeBridge(), counterSpec());
    await flush();
    const form = document.getElementById('form') as HTMLFormElement;
    const event = new SubmitEvent('submit', { bubbles: true, cancelable: true });
    form.dispatchEvent(event);
    await flush();
    expect(event.defaultPrevented).toBe(true);
    expect(text('seen')).toBe('save:form:{"off":"false","on":"true","title":"T & U"}');
  });

  it('runs the form action once when its submit button is clicked', async () => {
    const save = vi.fn();
    mountView(document, fakeBridge(), counterSpec({ actions: { ...counterSpec().actions, save } }));
    await flush();
    click('submit');
    await flush();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('runs the form action on a submit button click when form submission is blocked', async () => {
    // an iframe sandbox without allow-forms blocks submission before the
    // submit event fires; a no-op requestSubmit plays that here
    vi.spyOn(HTMLFormElement.prototype, 'requestSubmit').mockImplementation(() => {});
    const save = vi.fn();
    mountView(document, fakeBridge(), counterSpec({ actions: { save } }));
    await flush();
    const event = new MouseEvent('click', { bubbles: true, cancelable: true });
    (document.getElementById('submit') as HTMLElement).dispatchEvent(event);
    await flush();
    expect(event.defaultPrevented).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0]?.[0].element.id).toBe('form');
  });

  it('runs the form action once on Enter in a field (a click on the default button)', async () => {
    const save = vi.fn();
    mountView(document, fakeBridge(), counterSpec({ actions: { save } }));
    await flush();
    // implicit submission: the browser clicks the form's first submit button
    const button = document.querySelector('#form [type="submit"], #form button:not([type])');
    const enter = new MouseEvent('click', { bubbles: true, cancelable: true });
    (button as HTMLElement).dispatchEvent(enter);
    await flush();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('runs nothing when a required field is empty', async () => {
    const save = vi.fn();
    const inc = vi.fn();
    mountView(document, fakeBridge(), counterSpec({ actions: { save, inc } }));
    await flush();
    const title = document.querySelector('input[name="title"]') as HTMLInputElement;
    title.required = true;
    title.value = '';
    click('submit');
    click('submit-input');
    await flush();
    expect(save).not.toHaveBeenCalled();
    expect(inc).not.toHaveBeenCalled();
  });

  it('does not run the form action again on a submit after a handled click', async () => {
    const save = vi.fn();
    mountView(document, fakeBridge(), counterSpec({ actions: { save } }));
    await flush();
    const submitter = document.getElementById('submit') as HTMLButtonElement;
    submitter.click();
    const event = new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter });
    (document.getElementById('form') as HTMLFormElement).dispatchEvent(event);
    await flush();
    expect(event.defaultPrevented).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('runs the form action once on a submit event alone', async () => {
    const save = vi.fn();
    mountView(document, fakeBridge(), counterSpec({ actions: { save } }));
    await flush();
    const event = new SubmitEvent('submit', { bubbles: true, cancelable: true });
    (document.getElementById('form') as HTMLFormElement).dispatchEvent(event);
    await flush();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('runs the form action once on requestSubmit()', async () => {
    const save = vi.fn();
    mountView(document, fakeBridge(), counterSpec({ actions: { save } }));
    await flush();
    (document.getElementById('form') as HTMLFormElement).requestSubmit();
    await flush();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('submits the form, not its own action, when a submit input with an action is clicked', async () => {
    const save = vi.fn();
    const inc = vi.fn();
    mountView(document, fakeBridge(), counterSpec({ actions: { save, inc } }));
    await flush();
    click('submit-input');
    await flush();
    expect(save).toHaveBeenCalledTimes(1);
    expect(inc).not.toHaveBeenCalled();
  });

  it('runs the action of a type-less button outside any form', async () => {
    const view = mountView(document, fakeBridge(), counterSpec());
    await flush();
    click('typeless');
    await flush();
    expect(view.state().count).toBe(1);
  });

  it('runs the own action of a submit button in a form without an action', async () => {
    const view = mountView(document, fakeBridge(), counterSpec());
    await flush();
    click('bare-submit');
    await flush();
    expect(view.state().count).toBe(1);
  });

  it('gives a click action the values of its closest form', async () => {
    mountView(document, fakeBridge(), counterSpec());
    await flush();
    click('peek');
    await flush();
    expect(text('seen')).toBe('peek:peek:{"off":"false","on":"true","title":"T & U"}');
  });

  it('gives a click action outside any form no values', async () => {
    const inc = vi.fn();
    mountView(document, fakeBridge(), counterSpec({ actions: { inc } }));
    await flush();
    click('inc');
    await flush();
    expect(inc.mock.calls[0]?.[0].form).toEqual({});
  });

  it('does not run the form action on a click inside the form', async () => {
    const save = vi.fn();
    mountView(document, fakeBridge(), counterSpec({ actions: { save } }));
    await flush();
    (document.querySelector('input[name="title"]') as HTMLElement).click();
    await flush();
    expect(save).not.toHaveBeenCalled();
  });

  it('prevents the default of a form without an action and runs nothing', async () => {
    const view = mountView(document, fakeBridge(), counterSpec());
    await flush();
    const event = new SubmitEvent('submit', { bubbles: true, cancelable: true });
    (document.getElementById('bare') as HTMLFormElement).dispatchEvent(event);
    click('plain');
    await flush();
    expect(event.defaultPrevented).toBe(true);
    expect(view.state()).toEqual(INITIAL);
  });

  it('does nothing for an unknown action, prototype names included', async () => {
    const view = mountView(document, fakeBridge(), counterSpec());
    await flush();
    const before = document.getElementById('app')?.innerHTML;
    click('ghost');
    click('proto');
    await flush();
    expect(view.state()).toEqual(INITIAL);
    expect(document.getElementById('app')?.innerHTML).toBe(before);
  });

  it('shows an error above the view when an action throws, keeping the state', async () => {
    const view = mountView(document, fakeBridge(), counterSpec());
    await flush();
    click('inc');
    await flush();
    click('boom');
    await flush();
    const app = document.getElementById('app') as HTMLElement;
    expect(app.innerHTML.startsWith(ERROR_ACTION)).toBe(true);
    expect(text('count')).toBe('1');
    expect(view.state().count).toBe(1);
    click('inc');
    await flush();
    expect(app.innerHTML).not.toContain('Something went wrong.');
    expect(text('count')).toBe('2');
  });

  it('shows an error when an async action rejects, keeping what it set', async () => {
    const view = mountView(document, fakeBridge(), counterSpec());
    await flush();
    click('reject');
    await flush();
    expect(document.getElementById('app')?.innerHTML.startsWith(ERROR_ACTION)).toBe(true);
    expect(view.state().count).toBe(100);
    expect(text('count')).toBe('100');
  });

  it('clears the action error on the next tool result', async () => {
    const bridge = fakeBridge();
    mountView(document, bridge, counterSpec());
    await flush();
    click('boom');
    await flush();
    bridge.emitResult({ ok: true, data: { n: 1 } });
    expect(document.getElementById('app')?.innerHTML).not.toContain('Something went wrong.');
  });

  it('gives an async action the live state after it awaits', async () => {
    const bridge = fakeBridge();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const view = mountView(
      document,
      bridge,
      counterSpec({
        actions: {
          inc: async (ctx) => {
            await gate;
            ctx.set({ ...ctx.state, count: ctx.state.count + 1 });
          },
        },
      }),
    );
    await flush();
    click('inc');
    bridge.emitResult({ ok: true, data: { n: 9 } });
    release();
    await flush();
    expect(view.state()).toEqual({ ...INITIAL, count: 1, last: 'ok:9' });
  });

  it('passes the bridge to actions', async () => {
    const bridge = fakeBridge();
    mountView(
      document,
      bridge,
      counterSpec({
        actions: {
          inc: async ({ bridge: b, state, set }) => {
            const outcome = await b.callTool('get_stats', { tag: 't' });
            set({ ...state, last: outcome.ok ? 'called' : 'failed' });
          },
        },
      }),
    );
    await flush();
    click('inc');
    await flush();
    expect(bridge.callTool).toHaveBeenCalledWith('get_stats', { tag: 't' });
    expect(text('last')).toBe('called');
  });

  it('shows only the connect error when the host does not connect', async () => {
    const bridge = fakeBridge(new Error('no host'));
    mountView(document, bridge, counterSpec());
    await flush();
    const app = document.getElementById('app') as HTMLElement;
    expect(app.innerHTML).toBe('<p class="error">Could not connect to the host.</p>');
    bridge.emitResult({ ok: true, data: { n: 1 } });
    expect(app.innerHTML).toBe('<p class="error">Could not connect to the host.</p>');
    expect(bridge.notifySize).not.toHaveBeenCalled();
  });

  it('applies the host context on connect and on each change', async () => {
    const bridge = fakeBridge({ theme: 'dark', variables: { '--color-text-primary': '#fff' } });
    mountView(document, bridge, counterSpec());
    await flush();
    const root = document.documentElement;
    expect(root.getAttribute('data-theme')).toBe('dark');
    expect(root.style.getPropertyValue('--color-text-primary')).toBe('#fff');
    bridge.emitContext({ theme: 'light' });
    expect(root.getAttribute('data-theme')).toBe('light');
    expect(root.style.getPropertyValue('--color-text-primary')).toBe('#fff');
  });

  it('reports the height after connecting and after each render that changed it', async () => {
    let height = 100.2;
    vi.spyOn(document.documentElement, 'getBoundingClientRect').mockImplementation(
      () => ({ height }) as DOMRect,
    );
    const bridge = fakeBridge();
    mountView(document, bridge, counterSpec());
    expect(bridge.notifySize).not.toHaveBeenCalled();
    await flush();
    expect(bridge.notifySize.mock.calls).toEqual([[101]]);
    bridge.emitResult({ ok: true, data: { n: 1 } });
    expect(bridge.notifySize).toHaveBeenCalledTimes(1);
    height = 250;
    bridge.emitResult({ ok: true, data: { n: 2 } });
    bridge.emitResult({ ok: true, data: { n: 3 } });
    expect(bridge.notifySize.mock.calls).toEqual([[101], [250]]);
  });
});

describe('view functions that throw', () => {
  const NOTICE = ERROR_ACTION;

  it('shows the notice when the first render throws, and renders once the state allows', async () => {
    const bridge = fakeBridge();
    const view = mountView(
      document,
      bridge,
      counterSpec({
        render: (s) => {
          if (s.count === 0) throw new Error('render');
          return html`<p id="count">${s.count}</p>`;
        },
        toolResult: (s) => ({ ...s, count: 1 }),
      }),
    );
    const app = document.getElementById('app') as HTMLElement;
    expect(app.innerHTML).toBe(NOTICE);
    await flush();
    expect(view.state()).toEqual(INITIAL);
    bridge.emitResult({ ok: true, data: {} });
    expect(app.innerHTML).toBe('<p id="count">1</p>');
  });

  it('does not throw out of startView when the first render throws', () => {
    vi.spyOn(window.parent, 'postMessage').mockImplementation(() => undefined);
    const spec = counterSpec({
      render: () => {
        throw new Error('render');
      },
    });
    expect(() => startView(window, 'v', spec)).not.toThrow();
    expect(document.getElementById('app')?.innerHTML).toBe(NOTICE);
  });

  it('recovers from a throwing render on the next state change', async () => {
    const bridge = fakeBridge();
    mountView(
      document,
      bridge,
      counterSpec({
        render: (s) => {
          if (s.last === 'ok:1') throw new Error('render');
          return html`<p id="last">${s.last}</p>`;
        },
      }),
    );
    await flush();
    expect(() => bridge.emitResult({ ok: true, data: { n: 1 } })).not.toThrow();
    expect(document.getElementById('app')?.innerHTML).toBe(NOTICE);
    bridge.emitResult({ ok: true, data: { n: 2 } });
    expect(document.getElementById('app')?.innerHTML).toBe('<p id="last">ok:2</p>');
  });

  it('keeps the state and shows the notice when toolResult throws, without afterToolResult', async () => {
    const bridge = fakeBridge();
    const after = vi.fn();
    const view = mountView(
      document,
      bridge,
      counterSpec({
        toolResult: (s, o) => {
          if (!o.ok) throw new Error('toolResult');
          return { ...s, last: 'fine' };
        },
        afterToolResult: after,
      }),
    );
    await flush();
    expect(() => bridge.emitResult({ ok: false, code: 'x', message: 'y' })).not.toThrow();
    await flush();
    expect(view.state()).toEqual(INITIAL);
    expect(document.getElementById('app')?.innerHTML.startsWith(NOTICE)).toBe(true);
    expect(text('count')).toBe('0');
    expect(after).not.toHaveBeenCalled();
    bridge.emitResult({ ok: true, data: {} });
    expect(document.getElementById('app')?.innerHTML).not.toContain('Something went wrong.');
    expect(after).toHaveBeenCalledTimes(1);
  });

  it('keeps the state and shows the notice when toolInput throws, clearing it on the next input', async () => {
    const bridge = fakeBridge();
    const view = mountView(
      document,
      bridge,
      counterSpec({
        toolInput: (s, args) => {
          if (args.bad) throw new Error('toolInput');
          return { ...s, seen: 'input' };
        },
      }),
    );
    await flush();
    expect(() => bridge.emitInput({ bad: true })).not.toThrow();
    expect(view.state()).toEqual(INITIAL);
    expect(document.getElementById('app')?.innerHTML.startsWith(NOTICE)).toBe(true);
    bridge.emitInput({});
    expect(view.state().seen).toBe('input');
    expect(document.getElementById('app')?.innerHTML).not.toContain('Something went wrong.');
  });
});

describe('field input', () => {
  interface Fields {
    values: Record<string, string>;
  }

  function fieldSpec(extra: Partial<ViewSpec<Fields>> = {}): ViewSpec<Fields> {
    return {
      initial: { values: {} },
      render: () => html`<form>
        <input name="title">
        <input type="checkbox" name="flag">
        <select name="pick"><option value="a">A</option><option value="b">B</option></select>
        <textarea name="body"></textarea>
        <input id="unnamed">
        <button id="b" type="button" name="btn">b</button>
      </form>`,
      toolResult: (s) => s,
      fieldInput: (s, name, value) => ({ values: { ...s.values, [name]: value } }),
      actions: {},
      ...extra,
    };
  }

  function fire(selector: string, type: 'input' | 'change', change?: (el: HTMLElement) => void) {
    const el = document.querySelector(selector) as HTMLElement;
    change?.(el);
    el.dispatchEvent(new Event(type, { bubbles: true }));
  }

  it('keeps each typed value in the state without re-rendering', () => {
    const view = mountView(document, fakeBridge(), fieldSpec());
    const input = document.querySelector('input[name="title"]');
    fire('input[name="title"]', 'input', (el) => {
      (el as HTMLInputElement).value = 'Hello';
    });
    fire('input[name="flag"]', 'change', (el) => {
      (el as HTMLInputElement).checked = true;
    });
    fire('select[name="pick"]', 'change', (el) => {
      (el as HTMLSelectElement).value = 'b';
    });
    fire('textarea[name="body"]', 'input', (el) => {
      (el as HTMLTextAreaElement).value = 'Text';
    });
    expect(view.state().values).toEqual({ title: 'Hello', flag: 'true', pick: 'b', body: 'Text' });
    // the same element: no render ran
    expect(document.querySelector('input[name="title"]')).toBe(input);
  });

  it('ignores an unnamed field and an element that is not a field', () => {
    const view = mountView(document, fakeBridge(), fieldSpec());
    fire('#unnamed', 'input');
    fire('#b', 'input');
    expect(view.state().values).toEqual({});
  });

  it('does nothing for a view without fieldInput', () => {
    const view = mountView(document, fakeBridge(), fieldSpec({ fieldInput: undefined }));
    fire('input[name="title"]', 'input');
    expect(view.state()).toEqual({ values: {} });
  });

  it('keeps the state and shows the notice when fieldInput throws', () => {
    const view = mountView(
      document,
      fakeBridge(),
      fieldSpec({
        fieldInput: () => {
          throw new Error('fieldInput');
        },
      }),
    );
    fire('input[name="title"]', 'input');
    expect(view.state()).toEqual({ values: {} });
    expect(document.getElementById('app')?.innerHTML.startsWith(ERROR_ACTION)).toBe(true);
  });
});

describe('focus across renders', () => {
  function focusSpec(markup: () => ReturnType<typeof html>): ViewSpec<number> {
    return { initial: 0, render: markup, toolResult: (n) => n + 1, actions: {} };
  }

  const fields = () => html`<input name="title" value="Hello world">
    <textarea name="body">Some text</textarea>
    <input id="code" value="abc">
    <select name="pick"><option value="a">A</option></select>
    <input type="checkbox" name="flag">
    <span id="label" tabindex="0">x</span>
    <p tabindex="0" class="plain">plain</p>`;

  async function rendered(markup = fields) {
    const bridge = fakeBridge();
    mountView(document, bridge, focusSpec(markup));
    await flush();
    return bridge;
  }

  const rerender = (bridge: ReturnType<typeof fakeBridge>) =>
    bridge.emitResult({ ok: true, data: {} });

  it('keeps focus and the caret on a field found by name', async () => {
    const bridge = await rendered();
    const input = document.querySelector('input[name="title"]') as HTMLInputElement;
    input.focus();
    input.setSelectionRange(2, 5);
    rerender(bridge);
    const after = document.querySelector('input[name="title"]') as HTMLInputElement;
    expect(after).not.toBe(input);
    expect(document.activeElement).toBe(after);
    expect([after.selectionStart, after.selectionEnd]).toEqual([2, 5]);
  });

  it('keeps the caret in a textarea', async () => {
    const bridge = await rendered();
    const area = document.querySelector('textarea') as HTMLTextAreaElement;
    area.focus();
    area.setSelectionRange(4, 4);
    rerender(bridge);
    const after = document.querySelector('textarea') as HTMLTextAreaElement;
    expect(document.activeElement).toBe(after);
    expect([after.selectionStart, after.selectionEnd]).toEqual([4, 4]);
  });

  it('finds an unnamed field by id', async () => {
    const bridge = await rendered();
    (document.getElementById('code') as HTMLInputElement).focus();
    rerender(bridge);
    expect(document.activeElement?.id).toBe('code');
  });

  it('refocuses a select and an element without a caret', async () => {
    const bridge = await rendered();
    (document.querySelector('select') as HTMLSelectElement).focus();
    rerender(bridge);
    expect(document.activeElement?.getAttribute('name')).toBe('pick');
    (document.getElementById('label') as HTMLElement).focus();
    rerender(bridge);
    expect(document.activeElement?.id).toBe('label');
  });

  it('refocuses a field whose caret is null', async () => {
    const bridge = await rendered();
    const box = document.querySelector('input[name="flag"]') as HTMLInputElement;
    box.focus();
    expect(box.selectionStart).toBeNull();
    rerender(bridge);
    expect(document.activeElement?.getAttribute('name')).toBe('flag');
  });

  it('refocuses nothing for an element without a name or id, or outside #app', async () => {
    const bridge = await rendered();
    (document.querySelector('p.plain') as HTMLElement).focus();
    rerender(bridge);
    expect(document.activeElement).toBe(document.body);
    const outside = document.createElement('input');
    outside.name = 'title';
    document.body.append(outside);
    outside.focus();
    rerender(bridge);
    expect(document.activeElement).toBe(outside);
  });

  it('refocuses nothing when the field is gone', async () => {
    let count = 0;
    const bridge = await rendered(() =>
      count++ === 0 ? html`<input name="title"><input id="code">` : html`<p>gone</p>`,
    );
    (document.querySelector('input[name="title"]') as HTMLInputElement).focus();
    rerender(bridge);
    expect(document.activeElement).toBe(document.body);
  });

  it('refocuses nothing when an id field is gone', async () => {
    let count = 0;
    const bridge = await rendered(() =>
      count++ === 0 ? html`<input id="code">` : html`<p id="other">gone</p>`,
    );
    (document.getElementById('code') as HTMLInputElement).focus();
    rerender(bridge);
    expect(document.activeElement).toBe(document.body);
  });

  it('still focuses a field whose caret cannot be set', async () => {
    const bridge = await rendered();
    const input = document.querySelector('input[name="title"]') as HTMLInputElement;
    input.focus();
    vi.spyOn(HTMLInputElement.prototype, 'setSelectionRange').mockImplementation(() => {
      throw new DOMException('no caret', 'InvalidStateError');
    });
    expect(() => rerender(bridge)).not.toThrow();
    expect(document.activeElement?.getAttribute('name')).toBe('title');
  });
});

describe('applyHostContext', () => {
  it('sets data-theme and each CSS variable on <html>', () => {
    applyHostContext(document, {
      theme: 'light',
      variables: { '--color-background-primary': '#fafafa', '--font-sans': 'system-ui' },
    });
    const root = document.documentElement;
    expect(root.getAttribute('data-theme')).toBe('light');
    expect(root.style.getPropertyValue('--color-background-primary')).toBe('#fafafa');
    expect(root.style.getPropertyValue('--font-sans')).toBe('system-ui');
  });

  it('changes nothing for an empty context', () => {
    applyHostContext(document, { theme: 'dark' });
    applyHostContext(document, {});
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(document.documentElement.getAttribute('style')).toBeNull();
  });
});

describe('startView', () => {
  it('connects to the parent window under the view name and mounts the view', async () => {
    const post = vi.spyOn(window.parent, 'postMessage').mockImplementation(() => undefined);
    const view = startView(window, 'link-editor', counterSpec());
    expect(text('count')).toBe('0');
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'ui/initialize',
        params: expect.objectContaining({ appInfo: { name: 'link-editor', version: '1' } }),
      }),
      '*',
    );
    window.dispatchEvent(
      new MessageEvent('message', {
        source: window.parent,
        data: { jsonrpc: '2.0', id: 1, result: { hostContext: { theme: 'dark' } } },
      }),
    );
    await flush();
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(view.state()).toEqual(INITIAL);
  });
});

describe('network', () => {
  it('blocks fetch and XHR in view tests and records each attempt', () => {
    expect(() => fetch('https://www.example.com/')).toThrow('network access is blocked in tests');
    expect(() => fetch(new Request('https://www.example.com/r'))).toThrow(
      'network access is blocked in tests',
    );
    expect(() => new XMLHttpRequest()).toThrow('network access is blocked in tests');
    expect(blockedRequests.splice(0)).toEqual([
      'fetch https://www.example.com/',
      'fetch https://www.example.com/r',
      'XMLHttpRequest',
    ]);
  });

  it('records a fetch from an action even though the view catches its throw', async () => {
    mountView(
      document,
      fakeBridge(),
      counterSpec({
        actions: {
          inc: async () => {
            await fetch('https://www.example.com/api');
          },
        },
      }),
    );
    await flush();
    click('inc');
    await flush();
    expect(document.getElementById('app')?.innerHTML.startsWith(ERROR_ACTION)).toBe(true);
    // the setup's afterEach would fail this test on a non-empty list
    expect(blockedRequests.splice(0)).toEqual(['fetch https://www.example.com/api']);
  });

  it('makes no request when a view renders remote URLs', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    mountView(document, fakeBridge(), {
      initial: null,
      render: () => html`<img src="https://www.example.com/a.png">
        <link rel="stylesheet" href="https://www.example.com/a.css">
        <script src="https://www.example.com/a.js"></script>`,
      toolResult: (s) => s,
      actions: {},
    });
    await flush();
    await (window as unknown as { happyDOM: { waitUntilComplete(): Promise<void> } }).happyDOM.waitUntilComplete();
    expect(document.querySelector('#app img')).not.toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(blockedRequests).toEqual([]);
  });
});
