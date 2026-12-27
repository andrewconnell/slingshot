import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import { loadSite } from "../src/content/load.ts";
import type { SiteContent, SiteData } from "../src/content/types.ts";

/** The site package folder. */
export const SITE_ROOT = join(import.meta.dirname, "..");

/** The real site, as the build loads it, with a pinned version. */
export function realSite(version = "v9.9.9"): SiteData {
  return loadSite({ root: SITE_ROOT, version });
}

/**
 * The real content plus the optional parts it leaves out (a workflow line,
 * section intros, a setup step with code and a used-on list), so their
 * rendering stays covered. Its screenshot is a fixed one.
 */
export function fullContent(content: SiteContent = realSite().content): SiteContent {
  return {
    ...content,
    hero: { ...content.hero, workflowLine: "uses: a/b@v9.9.9" },
    screenshot: { image: { src: "images/shot-light.png", srcDark: "images/shot-dark.png", alt: "A shot", width: 1600, height: 900 }, caption: "The shot." },
    howItWorks: { ...content.howItWorks!, intro: "How it works, briefly." },
    features: { ...content.features!, intro: "What you get." },
    quickStart: { ...content.quickStart!, steps: [{ text: "Check the tools.", code: { language: "bash", value: "node --version\nnpm --version" } }, ...content.quickStart!.steps] },
    usedOn: { sites: [{ name: "Example", href: "https://example.com/" }] },
  };
}

/** The screenshot block in site.yml, up to the next top-level key. */
export const SCREENSHOT_BLOCK = /\nscreenshot:\n(?: {2}.*\n|\n)*?(?=\S)/;

/** Gives a content copy a screenshot block with two small images. */
export function addScreenshot(c: ReturnType<typeof contentCopy>): void {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 90"/>';
  c.write("content/images/shot-light.svg", svg);
  c.write("content/images/shot-dark.svg", svg);
  c.edit("content/site.yml", SCREENSHOT_BLOCK, "\nscreenshot:\n  image:\n    src: images/shot-light.svg\n    srcDark: images/shot-dark.svg\n    alt: A shot\n\n");
}

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/**
 * A throwaway copy of content/ and public/ (and, beside it, a package.json
 * for versionFrom and docs/setup.md for includesFrom), so a test can break
 * one file and load the rest.
 */
export function contentCopy(): { root: string; read: (rel: string) => string; write: (rel: string, text: string) => void; edit: (rel: string, from: string | RegExp, to: string) => void } {
  const base = mkdtempSync(join(tmpdir(), "site-content-"));
  made.push(base);
  const root = join(base, "site");
  cpSync(join(SITE_ROOT, "content"), join(root, "content"), { recursive: true });
  cpSync(join(SITE_ROOT, "public"), join(root, "public"), { recursive: true });
  writeFileSync(join(base, "package.json"), JSON.stringify({ version: "1.2.3" }));
  mkdirSync(join(base, "docs"));
  cpSync(join(SITE_ROOT, "..", "docs", "setup.md"), join(base, "docs", "setup.md"));
  const read = (rel: string) => readFileSync(join(root, rel), "utf8");
  const write = (rel: string, text: string) => writeFileSync(join(root, rel), text);
  const edit = (rel: string, from: string | RegExp, to: string) => {
    const before = read(rel);
    const after = before.replace(from, to);
    if (after === before) throw new Error(`edit: ${String(from)} not found in ${rel}`);
    write(rel, after);
  };
  return { root, read, write, edit };
}
