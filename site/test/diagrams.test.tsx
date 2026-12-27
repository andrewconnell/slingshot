import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Diagram } from "../src/components/Diagram.tsx";
import { HowItWorks } from "../src/components/HowItWorks.tsx";
import { loadSite } from "../src/content/load.ts";
import { renderMarkdown } from "../src/generate/markdown.ts";
import { readHash, sourceHash, THEMES, type Theme } from "../tools/diagrams/lib.mts";
import { contentCopy, realSite, SITE_ROOT } from "./helpers.ts";

const SECTION = "content/sections/how-it-works.md";
const themes = Object.keys(THEMES) as Theme[];
const sources = readdirSync(join(SITE_ROOT, "content", "diagrams")).filter((f) => f.endsWith(".mmd"));
const source = (file: string) => readFileSync(join(SITE_ROOT, "content", "diagrams", file), "utf8");
const drawings = sources.flatMap((file) =>
  themes.map((theme) => {
    const name = `diagram-${file.replace(/\.mmd$/, "")}-${theme}.svg`;
    return { file, theme, name, svg: readFileSync(join(SITE_ROOT, "content", "images", name), "utf8") };
  }),
);

/** A content copy whose how-it-works section shows a two-line diagram. */
function withDiagram(): ReturnType<typeof contentCopy> {
  const c = contentCopy();
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="300.4" height="200"/>';
  c.write("content/diagrams/flow.mmd", 'flowchart TD\n  a{{"In"}} --> b["Out"]\n');
  c.write("content/images/diagram-flow-light.svg", svg);
  c.write("content/images/diagram-flow-dark.svg", svg);
  c.write(SECTION, "---\ntitle: How\ndiagram: flow\ndiagramAlt: In goes out.\n---\n\n## One\n\nFirst.\n");
  return c;
}

describe("the committed drawings", () => {
  it("every SVG matches its source", () => {
    expect(sources.length).toBeGreaterThan(0);
    for (const { file, theme, name, svg } of drawings) {
      expect(readHash(svg), `${name} is stale: run npm run diagrams`).toBe(sourceHash(source(file), theme));
    }
  });

  it("has no drawing without a source", () => {
    const committed = readdirSync(join(SITE_ROOT, "content", "images")).filter((f) => /^diagram-.*\.svg$/.test(f));
    expect(committed.sort()).toEqual(drawings.map((d) => d.name).sort());
  });

  it("every SVG stands alone", () => {
    for (const { name, svg } of drawings) {
      expect(svg, name).not.toMatch(/<script|<foreignObject|@import/i);
      expect(svg.replace(/\sxmlns(:\w+)?="[^"]*"/g, ""), name).not.toMatch(/http/i);
      // a url() may name a part of the file or carry its data, nothing else
      for (const [, target] of svg.matchAll(/url\(\s*(?:&quot;|["'])?([^)]{0,40})/g)) expect(target, name).toMatch(/^(#|data:font\/woff2)/);
      const root = /<svg\b[^>]*>/.exec(svg)?.[0];
      expect(root, name).toMatch(/\swidth="[\d.]+"/);
      expect(root, name).toMatch(/\sheight="[\d.]+"/);
    }
  });
});

describe("the hash", () => {
  it("the hash follows the source and the theme", () => {
    const hash = sourceHash("flowchart TD", "light");
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(sourceHash("flowchart TD", "light")).toBe(hash);
    expect(sourceHash("flowchart LR", "light")).not.toBe(hash);
    expect(sourceHash("flowchart TD", "dark")).not.toBe(hash);
  });

  it("is read from the root element only", () => {
    expect(readHash('<svg width="1" data-source-hash="abc"><g/></svg>')).toBe("abc");
    expect(readHash('<svg width="1"><g data-source-hash="abc"/></svg>')).toBeUndefined();
  });
});

describe("a section's diagram", () => {
  it("loads a diagram", () => {
    const section = loadSite({ root: withDiagram().root }).content.howItWorks;
    expect(section?.diagram).toEqual({
      image: { src: "images/diagram-flow-light.svg", srcDark: "images/diagram-flow-dark.svg", alt: "In goes out.", width: 300, height: 200 },
      source: 'flowchart TD\n  a{{"In"}} --> b["Out"]',
    });
  });

  it("is optional", () => {
    const c = withDiagram();
    c.edit(SECTION, "diagram: flow\ndiagramAlt: In goes out.\n", "");
    expect(loadSite({ root: c.root }).content.howItWorks).toEqual({ title: "How", steps: [{ title: "One", text: "First." }] });
  });

  it("refuses an incomplete diagram", () => {
    const cases: Array<[(c: ReturnType<typeof contentCopy>) => void, RegExp]> = [
      [(c) => rmSync(join(c.root, "content/diagrams/flow.mmd")), /how-it-works\.md: diagram content\/diagrams\/flow\.mmd not found/],
      [(c) => rmSync(join(c.root, "content/images/diagram-flow-dark.svg")), /how-it-works\.md: diagram\.srcDark images\/diagram-flow-dark\.svg not found/],
      [(c) => c.edit(SECTION, "diagramAlt: In goes out.\n", ""), /how-it-works\.md: diagramAlt must be a non-empty string/],
      [(c) => c.edit(SECTION, "diagram: flow\n", ""), /how-it-works\.md: diagram must be a non-empty string/],
      [(c) => c.edit(SECTION, "diagram: flow", "diagram: ../flow"), /how-it-works\.md: diagram "\.\.\/flow" must be/],
    ];
    for (const [breakIt, message] of cases) {
      const c = withDiagram();
      breakIt(c);
      expect(() => loadSite({ root: c.root })).toThrow(message);
    }
  });

  it("index.md carries the source", () => {
    const md = renderMarkdown(loadSite({ root: withDiagram().root }));
    expect(md).toContain('## How\n\n```mermaid\nflowchart TD\n  a{{"In"}} --> b["Out"]\n```\n\nIn goes out.\n\n1. **One.** First.');
  });

  it("the page shows the image", () => {
    const section = loadSite({ root: withDiagram().root }).content.howItWorks!;
    const html = renderToStaticMarkup(<Diagram diagram={section.diagram!} />);
    const images = html.match(/<img[^>]*>/g) ?? [];
    expect(images).toHaveLength(2);
    for (const img of images) expect(img).toContain('alt="In goes out."');
    expect(images[0]).toContain('src="images/diagram-flow-light.svg"');
    expect(images[1]).toContain('src="images/diagram-flow-dark.svg"');
    expect(html).not.toContain("flowchart");
    // above the steps
    expect(renderToStaticMarkup(<HowItWorks section={section} />)).toMatch(/diagram-flow-dark\.svg[\s\S]*<ol/);
  });
});

describe("the real page", () => {
  it("shows the redirect diagram", () => {
    const { diagram } = realSite().content.howItWorks!;
    expect(diagram?.image.src).toBe("images/diagram-redirect-light.svg");
    expect(diagram?.source).toBe(source("redirect.mmd").trimEnd());
  });
});
