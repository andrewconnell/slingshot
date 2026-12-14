// The link editor's data: the narrowed open_link_editor and
// preview_open_graph results, the form (keyed by the CSV column names)
// and the arguments create_link and update_link get. Titles and
// OpenGraph values come from third-party pages, so they are only ever
// text.
import type { ToolOutcome } from '../shared/bridge';
import { arr, isObj, num, str, strOrNull } from '../shared/narrow';

export const UNEXPECTED_RESULT = 'The tool returned an unexpected result.';
export const MAX_TAGS = 20;

export interface OgView {
  title: string | null;
  description: string | null;
  image: string | null;
  siteName: string | null;
}

const UTM_KEYS = ['source', 'medium', 'campaign', 'term', 'content'] as const;
type UtmKey = (typeof UTM_KEYS)[number];
const OG_KEYS = ['title', 'description', 'image', 'siteName'] as const;

export interface LinkData {
  id: string;
  domain: string;
  slug: string;
  shortUrl: string;
  destination: string;
  title: string | null;
  status: number;
  tags: string[];
  utm: Record<UtmKey, string | null>;
  startsAt: string | null;
  expiresAt: string | null;
  expiredDestination: string | null;
  og: OgView;
  ogOverrides: OgView;
  ogPassthrough: boolean;
}

export interface Preview {
  status: 'idle' | 'loading' | 'ready' | 'error';
  /** The fetched card; null for an image-only preview. */
  og: OgView | null;
  /** Unchecked: the view renders it only when isImageDataUrl. */
  imageDataUrl: string | null;
  failure: string | null;
}

export interface EditorState {
  mode: 'create' | 'edit';
  link: LinkData | null;
  domains: string[];
  /** Every field's value as typed, keyed by its CSV column name. */
  form: Record<string, string>;
  tags: string[];
  preview: Preview;
  saving: boolean;
  error: string | null;
  saved: string | null;
  /** An open_link_editor result has been shown. */
  loaded: boolean;
  /** The id the editor was opened for; null for a new link. */
  target: string | null;
}

const IDLE: Preview = { status: 'idle', og: null, imageDataUrl: null, failure: null };

export const initialState: EditorState = {
  mode: 'create',
  link: null,
  domains: [],
  form: {},
  tags: [],
  preview: IDLE,
  saving: false,
  error: null,
  saved: null,
  loaded: false,
  target: null,
};

// The form keys, in the CSV's column names, and the link field each
// edits. `status` and `og_passthrough` are handled apart.
const TEXT_FIELDS = [
  ['domain', 'domain', false],
  ['slug', 'slug', false],
  ['destination', 'destination', false],
  ['title', 'title', true],
  ['starts_at', 'startsAt', true],
  ['expires_at', 'expiresAt', true],
  ['expired_destination', 'expiredDestination', true],
] as const;
const UTM_FIELDS = UTM_KEYS.map((key) => [`utm_${key}`, key] as const);
const OG_FIELDS = [
  ['og_title_override', 'title'],
  ['og_description_override', 'description'],
  ['og_image_override', 'image'],
  ['og_site_name_override', 'siteName'],
] as const;

/** The keys fieldInput and an action's form may change; new_tag is the tag being typed. */
export const FORM_KEYS: ReadonlySet<string> = new Set([
  ...TEXT_FIELDS.map(([key]) => key),
  'status',
  ...UTM_FIELDS.map(([key]) => key),
  'og_passthrough',
  ...OG_FIELDS.map(([key]) => key),
  'new_tag',
]);

function ogOf(value: unknown): OgView | null {
  if (!isObj(value)) return null;
  const og: Partial<OgView> = {};
  for (const key of OG_KEYS) {
    const v = strOrNull(value, key);
    if (v === undefined) return null;
    og[key] = v;
  }
  return og as OgView;
}

function stringsOf(value: unknown[] | null): string[] | null {
  if (value === null || !value.every((v) => typeof v === 'string')) return null;
  return value as string[];
}

/** A Link from a tool result, narrowed to what the editor uses; null if malformed. */
export function parseLink(value: unknown): LinkData | null {
  if (!isObj(value)) return null;
  const id = str(value, 'id');
  const domain = str(value, 'domain');
  const slug = str(value, 'slug');
  const shortUrl = str(value, 'shortUrl');
  const destination = str(value, 'destination');
  const title = strOrNull(value, 'title');
  const status = num(value, 'status');
  const tags = stringsOf(arr(value, 'tags'));
  const utmValue = value.utm;
  const startsAt = strOrNull(value, 'startsAt');
  const expiresAt = strOrNull(value, 'expiresAt');
  const expiredDestination = strOrNull(value, 'expiredDestination');
  const og = ogOf(value.og);
  const ogOverrides = ogOf(value.ogOverrides);
  const ogPassthrough = value.ogPassthrough;
  if (
    id === null ||
    domain === null ||
    slug === null ||
    shortUrl === null ||
    destination === null ||
    title === undefined ||
    status === null ||
    tags === null ||
    !isObj(utmValue) ||
    startsAt === undefined ||
    expiresAt === undefined ||
    expiredDestination === undefined ||
    og === null ||
    ogOverrides === null ||
    typeof ogPassthrough !== 'boolean'
  ) {
    return null;
  }
  const utm: Partial<Record<UtmKey, string | null>> = {};
  for (const key of UTM_KEYS) {
    const v = strOrNull(utmValue, key);
    if (v === undefined) return null;
    utm[key] = v;
  }
  return {
    id,
    domain,
    slug,
    shortUrl,
    destination,
    title,
    status,
    tags,
    utm: utm as Record<UtmKey, string | null>,
    startsAt,
    expiresAt,
    expiredDestination,
    og,
    ogOverrides,
    ogPassthrough,
  };
}

export interface Opened {
  link: LinkData | null;
  prefill: { destination: string | null; domain: string | null };
  domains: string[];
}

/** An open_link_editor result; null if malformed. */
export function parseEditor(data: Record<string, unknown>): Opened | null {
  const link = data.link === null ? null : parseLink(data.link);
  const prefill = data.prefill;
  const domains = stringsOf(arr(data, 'domains'));
  if ((link === null && data.link !== null) || !isObj(prefill) || domains === null) return null;
  const destination = strOrNull(prefill, 'destination');
  const domain = strOrNull(prefill, 'domain');
  if (destination === undefined || domain === undefined) return null;
  return { link, prefill: { destination, domain }, domains };
}

/** The form for a link: its current values, '' for null. */
export function formOf(link: LinkData): Record<string, string> {
  const form: Record<string, string> = {};
  for (const [key, field] of TEXT_FIELDS) form[key] = link[field] ?? '';
  form.status = String(link.status);
  for (const [key, utm] of UTM_FIELDS) form[key] = link.utm[utm] ?? '';
  form.og_passthrough = String(link.ogPassthrough);
  for (const [key, og] of OG_FIELDS) form[key] = link.ogOverrides[og] ?? '';
  return form;
}

/** A field's value as typed; '' for a field not filled yet. */
export function rawValue(state: EditorState, key: string): string {
  return state.form[key] ?? '';
}

/** A field's value, trimmed: what is sent. */
export function value(state: EditorState, key: string): string {
  return rawValue(state, key).trim();
}

// A select set to 'true' or 'false'; '' (Default) is not set.
function passthroughOf(state: EditorState): boolean | null {
  const v = value(state, 'og_passthrough');
  return v === 'true' ? true : v === 'false' ? false : null;
}

/**
 * create_link's arguments: every filled field, trimmed. No template, so
 * the domain's default template applies; status and passthrough are
 * sent only when the user picked one, so the template's apply too.
 */
export function createArgs(state: EditorState): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  for (const [key, field] of TEXT_FIELDS) {
    const v = value(state, key);
    if (v !== '') args[field] = v;
  }
  if (value(state, 'status') !== '') args.status = Number(value(state, 'status'));
  if (state.tags.length > 0) args.tags = [...state.tags];
  const utm: Record<string, string> = {};
  for (const [key, field] of UTM_FIELDS) {
    if (value(state, key) !== '') utm[field] = value(state, key);
  }
  if (Object.keys(utm).length > 0) args.utm = utm;
  const passthrough = passthroughOf(state);
  if (passthrough !== null) args.ogPassthrough = passthrough;
  const og: Record<string, string> = {};
  for (const [key, field] of OG_FIELDS) {
    if (value(state, key) !== '') og[field] = value(state, key);
  }
  if (Object.keys(og).length > 0) args.ogOverrides = og;
  return args;
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((tag) => b.includes(tag));
}

/**
 * update_link's arguments: the id and only the fields the user changed,
 * with null for a cleared nullable field; utm and ogOverrides with only
 * their changed keys. Null when nothing changed.
 */
export function updateArgs(state: EditorState): Record<string, unknown> | null {
  const link = state.link;
  if (link === null) return null;
  const before = formOf(link);
  const changes: Record<string, unknown> = {};
  // changed as typed, so a stored value with surrounding spaces the user
  // never touched is not rewritten; only what is sent is trimmed
  const changed = (key: string) => rawValue(state, key) !== before[key];
  for (const [key, field, nullable] of TEXT_FIELDS) {
    if (changed(key)) {
      changes[field] = nullable && value(state, key) === '' ? null : value(state, key);
    }
  }
  if (changed('status') && value(state, 'status') !== '') {
    changes.status = Number(value(state, 'status'));
  }
  const utm: Record<string, string | null> = {};
  for (const [key, field] of UTM_FIELDS) {
    if (changed(key)) utm[field] = value(state, key) === '' ? null : value(state, key);
  }
  if (Object.keys(utm).length > 0) changes.utm = utm;
  const passthrough = passthroughOf(state);
  if (passthrough !== null && passthrough !== link.ogPassthrough) {
    changes.ogPassthrough = passthrough;
  }
  const og: Record<string, string | null> = {};
  for (const [key, field] of OG_FIELDS) {
    if (changed(key)) og[field] = value(state, key) === '' ? null : value(state, key);
  }
  if (Object.keys(og).length > 0) changes.ogOverrides = og;
  if (!sameSet(state.tags, link.tags)) changes.tags = [...state.tags];
  return Object.keys(changes).length === 0 ? null : { id: link.id, ...changes };
}

/** The image the link's card shows: the override, else the fetched one. */
export function effectiveImage(link: LinkData): string | null {
  return link.ogOverrides.image ?? link.og.image;
}

/** The state with `form`'s known keys merged into its form. */
export function mergeForm(state: EditorState, form: Record<string, string>): EditorState {
  const known = Object.entries(form).filter(([key]) => FORM_KEYS.has(key));
  return { ...state, form: { ...state.form, ...Object.fromEntries(known) } };
}

// The state for a link the editor shows in edit mode.
function editing(state: EditorState, link: LinkData): EditorState {
  return { ...state, mode: 'edit', link, form: formOf(link), tags: [...link.tags] };
}

/**
 * An open_link_editor result. The same target again (a re-delivered
 * result) keeps the form as typed and only takes the new domain list;
 * another target replaces the editor. An error before the first result
 * is all the view shows; after it, the form stays.
 */
export function withToolResult(state: EditorState, outcome: ToolOutcome): EditorState {
  if (!outcome.ok) return { ...state, error: outcome.message };
  const opened = parseEditor(outcome.data);
  if (opened === null) return { ...state, error: UNEXPECTED_RESULT };
  const target = opened.link?.id ?? null;
  if (state.loaded && state.target === target) {
    return { ...state, domains: opened.domains, error: null };
  }
  const fresh: EditorState = { ...initialState, loaded: true, target, domains: opened.domains };
  if (opened.link !== null) return editing(fresh, opened.link);
  return {
    ...fresh,
    form: {
      domain: opened.prefill.domain ?? '',
      destination: opened.prefill.destination ?? '',
    },
  };
}

/**
 * The answer to create_link or update_link ({ link, … }). An update that
 * changed the destination or the card's image makes the shown preview
 * stale, so it goes back to idle and the view previews the new image.
 */
export function withSaved(state: EditorState, outcome: ToolOutcome): EditorState {
  const settled = { ...state, saving: false };
  if (!outcome.ok) return { ...settled, error: `${outcome.code}: ${outcome.message}` };
  const link = parseLink(outcome.data.link);
  if (link === null) return { ...settled, error: UNEXPECTED_RESULT };
  const before = state.mode === 'edit' ? state.link : null;
  const stale =
    before !== null &&
    (before.destination !== link.destination || effectiveImage(before) !== effectiveImage(link));
  const preview = stale ? IDLE : state.preview;
  return { ...editing(settled, link), preview, error: null, saved: `Saved ${link.shortUrl}` };
}

/** The answer to preview_open_graph. */
export function withPreview(state: EditorState, outcome: ToolOutcome): EditorState {
  const failed = (failure: string): EditorState => ({
    ...state,
    preview: { status: 'error', og: null, imageDataUrl: null, failure },
  });
  if (!outcome.ok) return failed(outcome.message);
  const data = outcome.data;
  const og = data.og === null ? null : ogOf(data.og);
  const failure = strOrNull(data, 'failure');
  const image = data.image;
  const dataUrl = isObj(image) ? str(image, 'dataUrl') : null;
  if (
    (og === null && data.og !== null) ||
    failure === undefined ||
    (image !== null && dataUrl === null)
  ) {
    return failed(UNEXPECTED_RESULT);
  }
  if (failure !== null) return failed(failure);
  return { ...state, preview: { status: 'ready', og, imageDataUrl: dataUrl, failure: null } };
}
