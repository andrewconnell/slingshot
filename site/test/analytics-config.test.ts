// The analytics block in site.yml, the build env that turns it on, and
// the tags and footer note each combination emits.
import { describe, expect, it } from "vitest";
import { analyticsEnv, ContentError, loadSite, type AnalyticsEnv } from "../src/content/load.ts";
import type { Analytics, SiteData } from "../src/content/types.ts";
import { AHREFS_SCRIPT, analyticsTags, renderHead } from "../src/generate/head.ts";
import { renderMarkdown } from "../src/generate/markdown.ts";
import { contentCopy, realSite, SITE_ROOT } from "./helpers.ts";

const ON: AnalyticsEnv = { on: true };

/** A content copy with the analytics block's values replaced. */
function withValues(values: { ahrefsKey?: string }) {
  const c = contentCopy();
  if (values.ahrefsKey !== undefined) c.edit("content/site.yml", /ahrefsKey: .*/, `ahrefsKey: "${values.ahrefsKey}"`);
  return c;
}

const load = (root: string, analytics?: AnalyticsEnv) => loadSite({ root, version: "v9.9.9", analytics });

describe("analyticsEnv", () => {
  it("turns analytics on only for SITE_ANALYTICS=on", () => {
    expect(analyticsEnv({})).toEqual({ on: false });
    expect(analyticsEnv({ SITE_ANALYTICS: "true" })).toEqual({ on: false });
    expect(analyticsEnv({ SITE_ANALYTICS: "on" })).toEqual({ on: true });
    expect(analyticsEnv({ SITE_ANALYTICS: " on\n" })).toEqual({ on: true });
  });
});

describe("the analytics block", () => {
  it("is off by default, whatever site.yml holds", () => {
    expect(realSite().content.analytics).toBeUndefined();
    expect(loadSite({ root: SITE_ROOT, analytics: { on: false } }).content.analytics).toBeUndefined();
  });

  it("with SITE_ANALYTICS=on, carries the real Ahrefs key and the footer note", () => {
    const a = loadSite({ root: SITE_ROOT, analytics: ON }).content.analytics;
    expect(a?.ahrefsKey).toBe("aDWE4nl0R5UehB//S89OJA");
    expect(a?.privacyNote).toMatch(/without cookies/);
    expect(a?.privacyNote).toContain("https://github.com/andrewconnell/slingshot/blob/main/docs/site.md#analytics");
  });

  it("names in the privacy note who gets the data and what is sent", () => {
    const note = loadSite({ root: SITE_ROOT, analytics: ON }).content.analytics?.privacyNote ?? "";
    for (const named of ["Ahrefs Web Analytics", "page", "referrer", "country", "city", "language", "browser", "operating system", "device", "screen size", "IP address", "clicks on links", "copy buttons", "theme switch", "GitHub", "`llms.txt`"]) {
      // "your device" is where nothing is stored, not what is sent
      expect(note.replace("your device", ""), named).toContain(named);
    }
  });

  it("turns on nothing when every value is empty", () => {
    const c = withValues({ ahrefsKey: "" });
    expect(load(c.root, ON).content.analytics).toBeUndefined();
  });

  it("accepts a null Ahrefs key as unset", () => {
    const c = contentCopy();
    c.edit("content/site.yml", /ahrefsKey: .*/, "ahrefsKey:");
    expect(load(c.root, ON).content.analytics).toBeUndefined();
  });

  it("is optional, and a site without it never has analytics", () => {
    const c = contentCopy();
    c.edit("content/site.yml", /\nanalytics:\n(?: {2}.*\n|\n)*/, "\n");
    expect(load(c.root, ON).content.analytics).toBeUndefined();
  });

  const bad: [string, (c: ReturnType<typeof contentCopy>) => void, AnalyticsEnv | undefined, RegExp][] = [
    ["an unknown key", (c) => c.edit("content/site.yml", "  privacyNote:", "  gaId: G-1\n  privacyNote:"), undefined, /analytics has unknown key: gaId/],
    ["an Ahrefs key with a quote", (c) => c.edit("content/site.yml", /ahrefsKey: .*/, `ahrefsKey: 'abc"defgh'`), undefined, /analytics.ahrefsKey must be an Ahrefs data key/],
    ["a missing privacy note", (c) => c.edit("content/site.yml", /\n {2}privacyNote: >-\n(?: {4}.*\n)*/, "\n"), undefined, /analytics.privacyNote must be a non-empty string/],
  ];
  for (const [name, breakIt, env, message] of bad) {
    it(`fails the build on ${name}`, () => {
      const c = contentCopy();
      breakIt(c);
      expect(() => load(c.root, env)).toThrow(ContentError);
      expect(() => load(c.root, env)).toThrow(message);
    });
  }
});

/** The real site with the given analytics, for the tag matrix. */
function siteWith(analytics: Analytics | undefined): SiteData {
  const site = realSite();
  return { ...site, content: { ...site.content, ...(analytics ? { analytics } : {}) } };
}

const scripts = (html: string) => html.match(/<script\b[^>]*>/g)?.filter((t) => !t.includes("application/ld+json")) ?? [];

describe("analytics tags", () => {
  it("are absent from a build with analytics off", () => {
    const site = realSite();
    expect(site.content.analytics).toBeUndefined();
    expect(analyticsTags(site)).toEqual([]);
    expect(scripts(renderHead(site))).toEqual([]);
  });

  it("emit exactly the Ahrefs tag for an Ahrefs key", () => {
    const tags = analyticsTags(siteWith({ ahrefsKey: "aDWE4nl0R5UehB//S89OJA", privacyNote: "n" }));
    expect(tags).toEqual([`<script src="${AHREFS_SCRIPT}" data-key="aDWE4nl0R5UehB//S89OJA" async></script>`]);
  });

  it("escape the key, even one the loader would refuse", () => {
    const [ahrefs] = analyticsTags(siteWith({ ahrefsKey: `a"><x`, privacyNote: "n" }));
    expect(ahrefs).toContain(`data-key="a&quot;&gt;&lt;x"`);
  });

  it("put the real config into the head as the only analytics script", () => {
    expect(scripts(renderHead(loadSite({ root: SITE_ROOT, analytics: ON })))).toEqual([`<script src="${AHREFS_SCRIPT}" data-key="aDWE4nl0R5UehB//S89OJA" async>`]);
  });
});

describe("the privacy note in index.md", () => {
  it("is absent with analytics off and present with them on", () => {
    expect(renderMarkdown(realSite())).not.toMatch(/without cookies/);
    const md = renderMarkdown(loadSite({ root: SITE_ROOT, version: "v9.9.9", analytics: ON }));
    expect(md.trimEnd().split("\n\n").at(-1)).toMatch(/^This page counts visits without cookies: .*\(https:\/\/github\.com\/.*#analytics\)\.$/);
  });
});
