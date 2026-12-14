// The only way a view builds markup: every interpolated value is
// escaped unless it is itself the output of `html`. Values from tool
// results (titles, OpenGraph text, not-found paths, referrer hosts)
// come from third parties and anonymous scanners.

export interface Html {
  readonly __html: string;
}

// Only instances of this class are trusted as markup, so an object from
// parsed JSON that merely has an __html key is escaped like any value.
class TrustedHtml implements Html {
  readonly __html: string;
  constructor(markup: string) {
    this.__html = markup;
  }
}

export type HtmlValue = Html | readonly Html[] | string | number | null | undefined | false;

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => ESCAPES[ch] as string);
}

function piece(value: HtmlValue): string {
  if (value === null || value === undefined || value === false) return '';
  if (value instanceof TrustedHtml) return value.__html;
  if (Array.isArray(value)) return value.map((item: HtmlValue) => piece(item)).join('');
  return escapeHtml(String(value));
}

export function html(strings: TemplateStringsArray, ...values: HtmlValue[]): Html {
  let markup = strings[0] as string;
  values.forEach((value, i) => {
    markup += piece(value) + (strings[i + 1] as string);
  });
  return new TrustedHtml(markup);
}

/**
 * True only for a base64 PNG, JPEG, GIF or WebP data URL: the one kind
 * of URL a view may put in an <img> (the default CSP allows `img-src
 * data:`, and SVG can carry script).
 */
export function isImageDataUrl(url: string): boolean {
  return /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+=*$/.test(url);
}
