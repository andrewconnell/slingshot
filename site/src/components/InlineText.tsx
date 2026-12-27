import type { ReactNode } from "react";

/**
 * Renders the inline Markdown subset that content fields allow:
 * `code`, **bold** and [label](https://url). Everything else is plain text.
 * `{rel=nofollow}` right after a link adds nofollow to it.
 * No HTML is ever injected, so content cannot add markup or scripts.
 */
const TOKEN = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\[[^\]]+\]\([^)\s]+\)(?:\{rel=nofollow\})?)/g;

export function InlineText({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(TOKEN)) {
    const index = match.index ?? 0;
    if (index > last) parts.push(text.slice(last, index));
    const token = match[0];
    const key = `${index}`;
    if (token.startsWith("`")) {
      parts.push(
        <code key={key} className="rounded-md border border-border-subtle bg-chip px-1.5 py-0.5 font-mono text-[0.875em] text-content">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("**")) {
      parts.push(
        <strong key={key} className="font-semibold text-content">
          {token.slice(2, -2)}
        </strong>,
      );
    } else {
      const [, label, href, nofollow] = /^\[([^\]]+)\]\(([^)]+)\)(\{rel=nofollow\})?$/.exec(token) ?? [];
      parts.push(
        <a
          key={key}
          href={href}
          {...(/^https?:\/\//.test(href ?? "") ? { target: "_blank", rel: nofollow ? "nofollow noopener noreferrer" : "noopener noreferrer" } : {})}
          className="font-medium text-content underline decoration-accent decoration-2 underline-offset-4 hover:decoration-accent-hover">
          {label}
        </a>,
      );
    }
    last = index + token.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}
