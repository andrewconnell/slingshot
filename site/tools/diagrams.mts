// Draws every content/diagrams/<name>.mmd as a light and a dark SVG,
// content/images/diagram-<name>-<theme>.svg, with Mermaid in the
// Playwright browser. The page shows them in an <img>, which can use
// none of the page's fonts, so each SVG carries Sora itself. Labels are
// measured in that same font: it is loaded before anything is drawn.
//
//   npm run diagrams    (then commit content/images/diagram-*.svg)
//
// Run it by hand after a change to the Mermaid version, the font or this
// tool too: the hash in each SVG covers only the source and the theme,
// so no test notices that those drawings are stale.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { sourceHash, THEMES, type Theme } from "./diagrams/lib.mts";

const root = join(import.meta.dirname, "..");
const modules = join(root, "node_modules");

/** The part of Mermaid's browser global used here. */
interface MermaidGlobal {
  initialize(config: object): void;
  render(id: string, source: string): Promise<{ svg: string }>;
}

async function main(): Promise<void> {
  const woff2 = readFileSync(join(modules, "@fontsource", "sora", "files", "sora-latin-400-normal.woff2")).toString("base64");
  // Sora is under the SIL Open Font License 1.1, which allows embedding
  const face = `/* Sora: Copyright 2019 The Sora Project Authors, SIL Open Font License 1.1 */@font-face{font-family:"Sora";font-weight:400;src:url(data:font/woff2;base64,${woff2}) format("woff2")}`;
  const sources = readdirSync(join(root, "content", "diagrams")).filter((f) => f.endsWith(".mmd"));

  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(`<!doctype html><style>${face}</style>`);
    await page.evaluate(() => document.fonts.load('16px "Sora"'));
    await page.addScriptTag({ path: join(modules, "mermaid", "dist", "mermaid.min.js") });
    for (const file of sources) {
      const name = `diagram-${file.slice(0, -".mmd".length)}`;
      const source = readFileSync(join(root, "content", "diagrams", file), "utf8");
      for (const theme of Object.keys(THEMES) as Theme[]) {
        const svg = await page.evaluate(
          async ({ name, source, config, face, hash }) => {
            const { mermaid } = globalThis as unknown as { mermaid: MermaidGlobal };
            mermaid.initialize(config);
            const { svg } = await mermaid.render(name, source);
            // through the DOM, so the file is well-formed XML
            const holder = document.createElement("div");
            holder.innerHTML = svg;
            const el = holder.querySelector("svg")!;
            el.setAttribute("data-source-hash", hash);
            const style = document.createElementNS("http://www.w3.org/2000/svg", "style");
            style.textContent = face;
            el.prepend(style);
            return new XMLSerializer().serializeToString(el);
          },
          { name, source, config: THEMES[theme], face, hash: sourceHash(source, theme) },
        );
        const out = join(root, "content", "images", `${name}-${theme}.svg`);
        writeFileSync(out, `${svg}\n`);
        console.log(`wrote ${out} (${(svg.length / 1024).toFixed(1)} KB)`);
      }
    }
  } finally {
    await browser.close();
  }
}

main().catch((err: unknown) => {
  console.error(`diagrams: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
