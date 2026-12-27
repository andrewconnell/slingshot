const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

/** One pass, so `&amp;amp;` becomes `&amp;`. Unknown references stay. */
function decodeEntities(text: string): string {
  return text.replace(
    /&(?:#x([0-9a-f]+)|#(\d+)|(amp|lt|gt|quot|apos));/gi,
    (
      whole: string,
      hex: string | undefined,
      dec: string | undefined,
      name: string | undefined,
    ) => {
      if (name !== undefined) return NAMED[name.toLowerCase()] as string;
      const code =
        hex === undefined ? Number(dec) : Number.parseInt(hex, 16);
      const isSurrogate = code >= 0xd800 && code <= 0xdfff;
      return code === 0 || code > 0x10ffff || isSurrogate
        ? whole
        : String.fromCodePoint(code);
    },
  );
}

const META_TAG = /<meta\s((?:"[^"]*"|'[^']*'|[^'">])*)>/gi;
const ATTRIBUTE = /([^\s=/"'>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
const REFRESH = /^\s*\d+(?:\.\d*)?\s*[;,]\s*url\s*=\s*(?:"([^"]*)"|'([^']*)'|(.*))/is;

/** The URL of the page's first usable `<meta http-equiv="refresh">`. */
export function metaRefreshUrl(html: string): string | null {
  const visible = html.replace(/<!--.*?(?:-->|$)/gs, '');
  for (const tag of visible.matchAll(META_TAG)) {
    const attributes = new Map<string, string>();
    for (const m of (tag[1] as string).matchAll(ATTRIBUTE)) {
      const name = (m[1] as string).toLowerCase();
      // HTML keeps the first of two attributes with one name
      if (!attributes.has(name)) {
        attributes.set(name, decodeEntities((m[2] ?? m[3] ?? m[4]) as string));
      }
    }
    if (attributes.get('http-equiv')?.trim().toLowerCase() !== 'refresh') {
      continue;
    }
    const target = REFRESH.exec(attributes.get('content') ?? '');
    const url = (target?.[1] ?? target?.[2] ?? target?.[3] ?? '').trim();
    if (url !== '') return url;
  }
  return null;
}
