// Runs a view: renders its state into #app through `html`, turns host
// notifications into state changes, and runs the view's named actions
// on clicks and form submits (event delegation on #app).
import { type Bridge, createBridge, type HostContext, type ToolOutcome, windowIo } from './bridge';
import { type Html, html } from './html';

export interface ActionContext<S> {
  /** The current state (read when accessed, so it is fresh after an await). */
  state: S;
  /** The [data-action] element or form; #app for afterToolResult. */
  element: HTMLElement;
  /** The closest form's values; each checkbox as 'true' or 'false'. */
  form: Record<string, string>;
  bridge: Bridge;
  set(next: S): void;
}

export interface ViewSpec<S> {
  initial: S;
  render(state: S): Html;
  toolResult(state: S, outcome: ToolOutcome): S;
  toolInput?(state: S, args: Record<string, unknown>): S;
  /**
   * A named field's value as the user types or picks it (each checkbox
   * as 'true' or 'false'). The state changes without a render, so a later
   * render (a tool result, an action) keeps what was typed.
   */
  fieldInput?(state: S, name: string, value: string): S;
  afterToolResult?(ctx: ActionContext<S>): void | Promise<void>;
  actions: Record<string, (ctx: ActionContext<S>) => void | Promise<void>>;
}

/** Sets data-theme and the host's CSS variables on <html>. */
export function applyHostContext(doc: Document, ctx: HostContext): void {
  const root = doc.documentElement;
  if (ctx.theme) root.setAttribute('data-theme', ctx.theme);
  for (const [name, value] of Object.entries(ctx.variables ?? {})) {
    root.style.setProperty(name, value);
  }
}

function formValues(form: HTMLFormElement | null): Record<string, string> {
  const values: Record<string, string> = {};
  if (!form) return values;
  for (const [name, value] of new FormData(form)) {
    if (typeof value === 'string') values[name] = value;
  }
  for (const box of form.querySelectorAll<HTMLInputElement>('input[type="checkbox"][name]')) {
    values[box.name] = box.checked ? 'true' : 'false';
  }
  return values;
}

// The form[data-action] that `el` submits, when `el` is one of its
// submit buttons; else null. A type-less <button> outside any form also
// reports type 'submit' but submits nothing.
function actionFormOf(el: Element): HTMLFormElement | null {
  if (!(el instanceof HTMLButtonElement || el instanceof HTMLInputElement)) return null;
  if (el.type !== 'submit' || el.form?.dataset.action === undefined) return null;
  return el.form;
}

// A field that had focus before a render, and its caret (null where the
// field has none).
interface FocusedField {
  name: string | null;
  id: string;
  start: number | null;
  end: number | null;
}

export function mountView<S>(doc: Document, bridge: Bridge, spec: ViewSpec<S>): { state(): S } {
  let app = doc.getElementById('app');
  if (!app) {
    app = doc.createElement('div');
    app.id = 'app';
    doc.body.append(app);
  }
  const root: HTMLElement = app;
  let state = spec.initial;
  // set when an action or a view function threw; shows the notice above
  // the view until the next state change
  let failed = false;
  let connectFailed = false;
  let connected = false;
  let lastHeight: number | null = null;

  function reportSize(): void {
    if (!connected) return;
    const height = Math.ceil(doc.documentElement.getBoundingClientRect().height);
    if (height === lastHeight) return;
    lastHeight = height;
    bridge.notifySize(height);
  }

  // The focused field inside #app, by name (else id), and its caret, so
  // a render does not take the field away from a user who is typing.
  function focusedField(): FocusedField | null {
    const active = doc.activeElement;
    if (!(active instanceof HTMLElement) || !root.contains(active)) return null;
    const name = active.getAttribute('name');
    if (name === null && active.id === '') return null;
    const text = active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement;
    return {
      name,
      id: active.id,
      start: text ? active.selectionStart : null,
      end: text ? active.selectionEnd : null,
    };
  }

  function refocus(field: FocusedField): void {
    const el =
      field.name !== null
        ? [...root.querySelectorAll<HTMLElement>('[name]')].find(
            (e) => e.getAttribute('name') === field.name,
          )
        : [...root.querySelectorAll<HTMLElement>('[id]')].find((e) => e.id === field.id);
    if (!el) return;
    el.focus();
    if (
      (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) &&
      field.start !== null &&
      field.end !== null
    ) {
      try {
        el.setSelectionRange(field.start, field.end);
      } catch {
        // the new field's type has no caret (a type changed between renders)
      }
    }
  }

  function render(): void {
    const focused = focusedField();
    let view = html`<p class="error">Could not connect to the host.</p>`;
    if (!connectFailed) {
      let body: Html | null = null;
      try {
        body = spec.render(state);
      } catch {
        failed = true;
      }
      view = html`${failed ? html`<p class="error">Something went wrong.</p>` : null}${body}`;
    }
    root.innerHTML = view.__html;
    if (focused) refocus(focused);
    reportSize();
  }

  function set(next: S): void {
    state = next;
    failed = false;
    render();
  }

  async function run(
    action: ViewSpec<S>['actions'][string],
    element: HTMLElement,
    form: Record<string, string>,
  ): Promise<void> {
    const ctx: ActionContext<S> = {
      get state() {
        return state;
      },
      element,
      form,
      bridge,
      set,
    };
    try {
      await action(ctx);
    } catch {
      failed = true;
      render();
    }
  }

  function runNamed(name: string, element: HTMLElement, form: HTMLFormElement | null): void {
    // own properties only, so data-action="constructor" runs nothing
    if (!Object.hasOwn(spec.actions, name)) return;
    const action = spec.actions[name] as ViewSpec<S>['actions'][string];
    void run(action, element, formValues(form));
  }

  root.addEventListener('click', (event) => {
    const target = event.target as Element;
    // A submit button of a form[data-action] runs the form's action on
    // its click: a host's iframe sandbox without allow-forms blocks form
    // submission before the submit event fires. Enter in a field clicks
    // the form's default button, so it lands here too.
    const submitter = target.closest('button, input');
    const form = submitter ? actionFormOf(submitter) : null;
    if (form) {
      event.preventDefault();
      if (form.reportValidity()) runNamed(form.dataset.action as string, form, form);
      return;
    }
    const el = target.closest<HTMLElement>('[data-action]');
    // a form's own action runs only through its submit buttons or submit
    if (!el || el instanceof HTMLFormElement) return;
    runNamed(el.dataset.action as string, el, el.closest('form'));
  });

  // The fallback for a submit with no submit button behind it (Enter in a
  // form without one, or requestSubmit()).
  root.addEventListener('submit', (event) => {
    // a view never navigates; only a form with an action runs anything
    event.preventDefault();
    const form = event.target as HTMLFormElement;
    // the click on that submit button already ran the action
    if (event.submitter && actionFormOf(event.submitter) === form) return;
    const name = form.dataset.action;
    if (name !== undefined) runNamed(name, form, form);
  });

  function onField(event: Event): void {
    const el = event.target;
    if (!spec.fieldInput) return;
    if (
      !(
        el instanceof HTMLInputElement ||
        el instanceof HTMLSelectElement ||
        el instanceof HTMLTextAreaElement
      ) ||
      el.name === ''
    ) {
      return;
    }
    const value =
      el instanceof HTMLInputElement && el.type === 'checkbox' ? String(el.checked) : el.value;
    try {
      state = spec.fieldInput(state, el.name, value);
    } catch {
      failed = true;
      render();
    }
  }
  root.addEventListener('input', onField);
  root.addEventListener('change', onField);

  // A view function that throws on host data shows the notice and keeps
  // the state; nothing escapes to the bridge's message listener.
  bridge.onToolInput((args) => {
    if (!spec.toolInput) return;
    try {
      state = spec.toolInput(state, args);
      failed = false;
    } catch {
      failed = true;
    }
    render();
  });

  bridge.onToolResult((outcome) => {
    if (connectFailed) return;
    let next: S;
    try {
      next = spec.toolResult(state, outcome);
    } catch {
      failed = true;
      render();
      return;
    }
    set(next);
    if (spec.afterToolResult) void run(spec.afterToolResult, root, {});
  });

  bridge.onHostContext((ctx) => applyHostContext(doc, ctx));

  render();
  bridge.connect().then(
    (ctx) => {
      applyHostContext(doc, ctx);
      connected = true;
      reportSize();
    },
    () => {
      connectFailed = true;
      render();
    },
  );

  return { state: () => state };
}

/** Starts a view in an MCP Apps iframe: the one call each apps/<view>/main.ts makes. */
export function startView<S>(win: Window, name: string, spec: ViewSpec<S>): { state(): S } {
  return mountView(win.document, createBridge(windowIo(win), name), spec);
}
