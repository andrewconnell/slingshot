// Pins the afdocs findings fixed on Zonekeeper: llms.txt links agents to
// markdown, and the page's text lines up with index.md.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { App } from "../src/App";
import { realSite } from "./helpers";

const { content, meta, llms } = realSite();
const links = [...llms.matchAll(/\]\((https?:\/\/[^)\s]+)\)/g)].map((m) => m[1]);

describe("llms.txt links", () => {
  it("point at markdown or text whenever they stay on the site", () => {
    const sameOrigin = links.filter((href) => href.startsWith(meta.url));
    expect(sameOrigin.length).toBeGreaterThan(0);
    for (const href of sameOrigin) expect(href).toMatch(/\.(md|txt)$/);
  });
});

describe("page text an HTML-to-markdown converter sees", () => {
  const html = renderToStaticMarkup(<App content={content} />);
  const text = (fragment: string) => fragment.replace(/<[^>]+>/g, "");

  it("separates the product name from the tagline in the heading", () => {
    const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1] ?? "";
    expect(text(h1)).toBe(`${content.product.name}: ${content.product.tagline}`);
  });

  it("marks the hero buttons as chrome, and shows no prompt glyph", () => {
    expect(html).toMatch(/<div[^>]*data-markdown-ignore[^>]*>(?:(?!<\/div>)[\s\S])*Read the setup guide/);
    expect(html).not.toMatch(/<span[^>]*data-markdown-ignore[^>]*>\s*\$\s*<\/span>/);
  });
});
