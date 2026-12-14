// The link editor, opened by open_link_editor: a form for a new link or
// an existing one, and a preview of its OpenGraph card. It saves through
// create_link or update_link and previews through the app-only
// preview_open_graph; it never fetches anything itself. Every field's
// typed value lives in the state (fieldInput), so a render never loses
// it.
import { type Html, html, isImageDataUrl } from '../shared/html';
import type { ActionContext, ViewSpec } from '../shared/mount';
import {
  createArgs,
  type EditorState,
  effectiveImage,
  FORM_KEYS,
  initialState,
  MAX_TAGS,
  mergeForm,
  rawValue,
  updateArgs,
  value,
  withPreview,
  withSaved,
  withToolResult,
} from './model';

const STATUSES = ['301', '302', '307', '308'];

function selected(on: boolean): Html | null {
  return on ? html` selected` : null;
}

function text(state: EditorState, name: string, label: string, placeholder = ''): Html {
  return html`<label>${label}
    <input name="${name}" value="${rawValue(state, name)}" placeholder="${placeholder}">
  </label>`;
}

// A select whose first option, on create only, is '' (Default): left
// alone, nothing is sent and the domain's template decides.
function choice(
  state: EditorState,
  name: string,
  label: string,
  options: ReadonlyArray<readonly [string, string]>,
  empty: string,
): Html {
  const current = rawValue(state, name);
  const all: ReadonlyArray<readonly [string, string]> =
    state.mode === 'create' ? [['', empty], ...options] : options;
  return html`<label>${label}
    <select name="${name}">${all.map(
      ([v, shown]) => html`<option value="${v}"${selected(v === current)}>${shown}</option>`,
    )}</select>
  </label>`;
}

function domainChoice(state: EditorState): Html {
  const current = rawValue(state, 'domain');
  // a prefilled domain outside the list stays, so nothing typed is lost
  const domains =
    current === '' || state.domains.includes(current) ? state.domains : [...state.domains, current];
  return choice(
    state,
    'domain',
    'Domain',
    domains.map((d) => [d, d] as const),
    'Choose a domain',
  );
}

function tagList(state: EditorState): Html {
  const items = state.tags.map(
    (tag) => html`<li class="tag">${tag}
      <button type="button" data-action="remove-tag" data-tag="${tag}" aria-label="Remove tag ${tag}">Remove</button>
    </li>`,
  );
  return html`<fieldset class="tags"><legend>Tags</legend>
    ${items.length === 0 ? html`<p class="muted">No tags.</p>` : html`<ul>${items}</ul>`}
    <label>New tag <input name="new_tag" value="${rawValue(state, 'new_tag')}" maxlength="64"></label>
    <button type="button" data-action="add-tag">Add tag</button>
  </fieldset>`;
}

// The card: overrides first, then the preview's fetched values (or the
// link's stored ones), then the link title. The image only as a checked
// data URL, at a fixed size so the view's height does not change when
// it decodes.
function card(state: EditorState): Html {
  const fetched = state.preview.og ?? state.link?.og ?? null;
  const pick = (override: string, fallback: string | null | undefined) =>
    value(state, override) || fallback || null;
  const title = pick('og_title_override', fetched?.title) ?? (value(state, 'title') || null);
  const description = pick('og_description_override', fetched?.description);
  const siteName = pick('og_site_name_override', fetched?.siteName);
  const image = state.preview.imageDataUrl;
  return html`<div class="card og-card">
    ${
      image !== null && isImageDataUrl(image)
        ? html`<img class="og-image" src="${image}" alt="" width="240" height="126">`
        : html`<div class="og-image og-none muted">No image</div>`
    }
    ${siteName !== null ? html`<p class="og-site muted">${siteName}</p>` : null}
    <p class="og-title">${title ?? '(no title)'}</p>
    ${description !== null ? html`<p class="og-description">${description}</p>` : null}
  </div>`;
}

function previewSection(state: EditorState): Html {
  const { preview } = state;
  let body: Html;
  if (preview.status === 'loading') {
    body = html`<p class="muted">Loading the preview…</p>`;
  } else if (preview.status === 'error') {
    body = html`<p class="muted">No preview: ${preview.failure}</p>`;
  } else if (preview.status === 'idle' && state.link === null) {
    body = html`<p class="muted">Press Preview to see the OpenGraph card.</p>`;
  } else {
    body = card(state);
  }
  return html`<section class="og-preview"><h2>OpenGraph preview</h2>${body}</section>`;
}

export function render(state: EditorState): Html {
  if (!state.loaded) {
    return state.error !== null
      ? html`<p class="error">${state.error}</p>`
      : html`<p class="muted">Waiting for the link.</p>`;
  }
  const create = state.mode === 'create';
  const heading = state.link === null ? 'New link' : `Edit ${state.link.shortUrl}`;
  return html`<h1>${heading}</h1>
    <form>
      <fieldset class="fields"${state.saving ? html` disabled` : null}>
        ${domainChoice(state)}
        ${text(state, 'slug', 'Slug', create ? 'random when empty' : '')}
        ${text(state, 'destination', 'Destination', 'https://')}
        ${text(state, 'title', 'Title')}
        ${choice(
          state,
          'status',
          'Redirect status',
          STATUSES.map((s) => [s, s] as const),
          'Default',
        )}
        ${tagList(state)}
        <fieldset><legend>UTM</legend>
          ${text(state, 'utm_source', 'Source')}
          ${text(state, 'utm_medium', 'Medium')}
          ${text(state, 'utm_campaign', 'Campaign')}
          ${text(state, 'utm_term', 'Term')}
          ${text(state, 'utm_content', 'Content')}
        </fieldset>
        <fieldset><legend>Schedule</legend>
          ${text(state, 'starts_at', 'Starts at', '2026-12-31T00:00:00Z')}
          ${text(state, 'expires_at', 'Expires at', '2026-12-31T00:00:00Z')}
          ${text(state, 'expired_destination', 'After it expires, go to', 'https://')}
        </fieldset>
        <fieldset><legend>OpenGraph</legend>
          ${choice(
            state,
            'og_passthrough',
            'Pass OpenGraph through',
            [
              ['true', 'On'],
              ['false', 'Off'],
            ],
            'Default',
          )}
          ${text(state, 'og_title_override', 'Title override')}
          ${text(state, 'og_description_override', 'Description override')}
          ${text(state, 'og_image_override', 'Image override', 'https://')}
          ${text(state, 'og_site_name_override', 'Site name override')}
        </fieldset>
        <button type="button" data-action="preview">Preview</button>
        ${
          state.saving
            ? html`<button type="button" data-action="save" disabled>Saving…</button>`
            : html`<button type="button" data-action="save">Save</button>`
        }
      </fieldset>
    </form>
    ${state.error !== null ? html`<p class="error">${state.error}</p>` : null}
    ${state.saved !== null ? html`<p class="saved">${state.saved}</p>` : null}
    ${previewSection(state)}`;
}

// Calls preview_open_graph and shows its answer. The state is read again
// after the await, so anything typed meanwhile stays.
async function runPreview(
  ctx: ActionContext<EditorState>,
  start: EditorState,
  args: Record<string, string>,
): Promise<void> {
  ctx.set({ ...start, error: null, preview: { ...start.preview, status: 'loading' } });
  const outcome = await ctx.bridge.callTool('preview_open_graph', args);
  ctx.set(withPreview(ctx.state, outcome));
}

// In edit mode with the preview idle (just opened, or reset by a save
// that changed the destination or image), show the stored image: the
// card needs it as a data URL.
async function previewStoredImage(ctx: ActionContext<EditorState>): Promise<void> {
  const { link, mode, preview } = ctx.state;
  const image = link === null ? null : effectiveImage(link);
  if (mode !== 'edit' || preview.status !== 'idle' || image === null) return;
  await runPreview(ctx, ctx.state, { image });
}

export const linkEditorView: ViewSpec<EditorState> = {
  initial: initialState,
  render,
  toolResult: withToolResult,
  fieldInput: (state, name, value) =>
    FORM_KEYS.has(name) ? { ...state, form: { ...state.form, [name]: value } } : state,
  afterToolResult: previewStoredImage,
  actions: {
    'add-tag': ({ state, form, set }) => {
      const merged = mergeForm(state, form);
      const tag = value(merged, 'new_tag');
      if (tag !== '' && !merged.tags.includes(tag) && merged.tags.length >= MAX_TAGS) {
        set({ ...merged, error: `A link has at most ${MAX_TAGS} tags.` });
        return;
      }
      const tags = tag === '' || merged.tags.includes(tag) ? merged.tags : [...merged.tags, tag];
      set({ ...merged, tags, error: null, form: { ...merged.form, new_tag: '' } });
    },
    'remove-tag': ({ state, form, element, set }) => {
      const merged = mergeForm(state, form);
      set({ ...merged, tags: merged.tags.filter((tag) => tag !== element.dataset.tag) });
    },
    preview: async (ctx) => {
      if (!ctx.state.loaded || ctx.state.preview.status === 'loading') return;
      const merged = mergeForm(ctx.state, ctx.form);
      const destination = value(merged, 'destination');
      if (destination === '') {
        ctx.set({ ...merged, error: 'Enter the destination URL to preview.' });
        return;
      }
      const image = value(merged, 'og_image_override');
      await runPreview(ctx, merged, image === '' ? { destination } : { destination, image });
    },
    save: async (ctx) => {
      if (!ctx.state.loaded || ctx.state.saving) return;
      const merged = mergeForm(ctx.state, ctx.form);
      let tool: string;
      let args: Record<string, unknown> | null;
      if (merged.mode === 'create') {
        if (value(merged, 'destination') === '') {
          ctx.set({ ...merged, saved: null, error: 'Enter the destination URL.' });
          return;
        }
        tool = 'create_link';
        args = createArgs(merged);
      } else {
        tool = 'update_link';
        args = updateArgs(merged);
        if (args === null) {
          ctx.set({ ...merged, error: null, saved: 'No changes.' });
          return;
        }
      }
      // saving disables the whole form, so nothing typed during the call
      // is lost when the saved link refills it
      ctx.set({ ...merged, saving: true, error: null, saved: null });
      const outcome = await ctx.bridge.callTool(tool, args);
      ctx.set(withSaved(ctx.state, outcome));
      await previewStoredImage(ctx);
    },
  },
};
