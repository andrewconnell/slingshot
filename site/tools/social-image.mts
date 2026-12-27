// Draws public/social.png, the 1200 x 630 Open Graph and Twitter card,
// from content/site.yml and the favicon. Deterministic: satori lays the
// card out with the Sora font files from @fontsource/sora and turns all
// text into paths, and resvg rasterizes the SVG, so no system font or
// browser is involved and the same inputs give the same bytes on any
// machine.
//
//   npm run social-image    (then commit public/social.png)
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Resvg } from "@resvg/resvg-js";
import satori from "satori";
import { loadSite } from "../src/content/load.ts";
import { plainText } from "../src/generate/urls.ts";

const root = join(import.meta.dirname, "..");
const WIDTH = 1200;
const HEIGHT = 630;

// the midnight theme from src/index.css
const colors = { bg: "#04070F", surface: "#0D1730", border: "rgba(255,255,255,.16)", content: "#E6EBF6", muted: "#9AA6C0", accent: "#ED944B" };

interface Node {
  type: string;
  props: { style?: Record<string, string | number>; children?: (Node | string)[] | Node | string; [key: string]: unknown };
}
const el = (type: string, style: Record<string, string | number>, children?: Node["props"]["children"]): Node => ({
  type,
  props: { style, ...(children === undefined ? {} : { children }) },
});

function font(weight: 400 | 600 | 700) {
  const file = join(root, "node_modules", "@fontsource", "sora", "files", `sora-latin-${weight}-normal.woff`);
  return { name: "Sora", data: readFileSync(file), weight, style: "normal" as const };
}

async function main(): Promise<void> {
  // the loader checks the card exists; on a first run, give it a blank one
  const blank = join(root, "public", "social.png");
  if (!existsSync(blank)) {
    writeFileSync(blank, new Resvg(`<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}"/>`).render().asPng());
  }
  // the card carries no version, so a release does not change it
  const { content, meta } = loadSite({ root, version: "v0.0.0" });
  const host = new URL(meta.url).host;
  // the mark is the favicon itself, twice its size. resvg ignores the
  // file's dark-mode media query, so the card gets its light-tab colors.
  const favicon = readFileSync(join(root, "public", "favicon.svg")).toString("base64");
  const mark: Node = { type: "img", props: { src: `data:image/svg+xml;base64,${favicon}`, width: 64, height: 64 } };

  // the project's artwork from andrewconnell.com/projects/, faint enough
  // that the text over it keeps its contrast. It is a background, because
  // satori paints positioned children over the text.
  const art = readFileSync(join(root, "tools", "social-art.svg")).toString("base64");

  const card = el(
    "div",
    { width: WIDTH, height: HEIGHT, boxSizing: "border-box", display: "flex", flexDirection: "column", justifyContent: "space-between", padding: "56px 80px 52px", backgroundColor: colors.bg, backgroundImage: `url(data:image/svg+xml;base64,${art})`, backgroundSize: "1160px 580px", backgroundPosition: "80px 25px", backgroundRepeat: "no-repeat", color: colors.content, fontFamily: "Sora", borderTop: `10px solid ${colors.accent}` },
    [
      el("div", { display: "flex", alignItems: "center", gap: 20 }, [mark, el("div", { fontSize: 40, fontWeight: 600, letterSpacing: -0.5 }, content.product.name)]),
      el("div", { display: "flex", flexDirection: "column", gap: 22 }, [
        el("div", { fontSize: 68, fontWeight: 700, lineHeight: 1.05, letterSpacing: -2.5 }, content.product.tagline),
        el("div", { fontSize: 27, lineHeight: 1.4, color: colors.muted, maxWidth: 980 }, plainText(content.product.description)),
      ]),
      el("div", { display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 26, color: colors.muted }, [
        el("div", { display: "flex" }, host),
        el("div", { display: "flex", padding: "10px 22px", borderRadius: 14, borderWidth: 2, borderStyle: "solid", borderColor: "#2A3550", backgroundColor: colors.surface, color: colors.content, fontWeight: 600 }, meta.software.operatingSystem),
      ]),
    ],
  );

  const svg = await satori(card as unknown as Parameters<typeof satori>[0], { width: WIDTH, height: HEIGHT, fonts: [font(400), font(600), font(700)] });
  const png = new Resvg(svg, { fitTo: { mode: "width", value: WIDTH }, font: { loadSystemFonts: false } }).render().asPng();
  const out = join(root, "public", meta.socialImage.src);
  writeFileSync(out, png);
  console.log(`wrote ${out} (${WIDTH}x${HEIGHT})`);
}

main().catch((err: unknown) => {
  console.error(`social-image: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
