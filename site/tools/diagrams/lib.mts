// What a diagram drawing depends on besides its source: the Mermaid
// configuration of each theme, with the colors read from src/index.css.
// The hash of both is stored in every SVG, so a test can tell when a
// drawing is stale without a browser.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export type Theme = "light" | "dark";

const css = readFileSync(join(import.meta.dirname, "..", "..", "src", "index.css"), "utf8");

/** Reads one of the page's color variables from a rule of src/index.css. */
function color(selector: ":root" | ".dark", name: string): string {
  const rule = css.split(`\n${selector} {`)[1]?.split("\n}")[0] ?? "";
  const value = new RegExp(`--${name}: ([^;]+);`).exec(rule)?.[1];
  if (!value) throw new Error(`src/index.css: ${selector} has no --${name}`);
  return value;
}

/** The whole Mermaid configuration for a theme. */
function config(selector: ":root" | ".dark"): object {
  const c = (name: string) => color(selector, name);
  return {
    theme: "base",
    themeVariables: {
      fontFamily: "Sora",
      fontSize: "15px",
      background: c("card"),
      mainBkg: c("chip"),
      nodeBorder: c("muted"),
      nodeTextColor: c("content"),
      lineColor: c("accent"),
      edgeLabelBackground: c("card"),
      flowchartEdgeLabelColor: c("content"),
    },
    fontFamily: "Sora",
    htmlLabels: false,
    flowchart: { useMaxWidth: false, nodeSpacing: 20, rankSpacing: 36, padding: 8, diagramPadding: 4, wrappingWidth: 130 },
    securityLevel: "strict",
    deterministicIds: true,
  };
}

export const THEMES: Record<Theme, object> = { light: config(":root"), dark: config(".dark") };

/** SHA-256 of a diagram's source and the theme it is drawn in. */
export function sourceHash(source: string, theme: Theme): string {
  return createHash("sha256").update(source).update("\0").update(JSON.stringify(THEMES[theme])).digest("hex");
}

/** The hash stored on a drawing's root element. */
export function readHash(svg: string): string | undefined {
  return /<svg\b[^>]*\sdata-source-hash="([^"]*)"/.exec(svg)?.[1];
}
