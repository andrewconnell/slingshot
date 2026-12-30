// The build env that carries the analytics ids, the analytics block in
// site.yml, and the tags and footer note each combination emits.
import { describe, expect, it } from "vitest";
import { ANALYTICS_VARIABLES, analyticsEnv, ContentError, loadSite, type AnalyticsEnv } from "../src/content/load.ts";
import type { Analytics, SiteData } from "../src/content/types.ts";
import { analyticsTags, renderHead } from "../src/generate/head.ts";
import { renderMarkdown } from "../src/generate/markdown.ts";
import { ANALYTICS_TEST_IDS } from "../tools/test-visual/lib.mts";
import { contentCopy, realSite, SITE_ROOT } from "./helpers.ts";

const ALL = ANALYTICS_TEST_IDS;
const site = (ids: AnalyticsEnv["ids"], { on = true, root = SITE_ROOT } = {}) => loadSite({ root, version: "v9.9.9", analytics: { on, ids } });
const load = (ids: AnalyticsEnv["ids"], options?: { on?: boolean; root?: string }) => site(ids, options).content.analytics;

const without = (name: string) => Object.fromEntries(Object.entries(ALL).filter(([key]) => key !== name));

describe("analyticsEnv", () => {
  it("turns analytics on only for SITE_ANALYTICS=on", () => {
    expect(analyticsEnv({}).on).toBe(false);
    expect(analyticsEnv({ SITE_ANALYTICS: "true" }).on).toBe(false);
    expect(analyticsEnv({ SITE_ANALYTICS: "off" }).on).toBe(false);
    expect(analyticsEnv({ SITE_ANALYTICS: "on" }).on).toBe(true);
    expect(analyticsEnv({ SITE_ANALYTICS: " on\n" }).on).toBe(true);
  });

  it("takes the placeholder REPLACE_THIS as unset", () => {
    expect(analyticsEnv({ GOOGLE_ANALYTICS_ID: "G-TEST123456", MICROSOFT_CLARITY_ID: "REPLACE_THIS" }).ids).toEqual({ GOOGLE_ANALYTICS_ID: "G-TEST123456" });
  });

  it("reads and trims the five ids, and drops empty ones", () => {
    expect(analyticsEnv({ ...ALL, PATH: "/bin" }).ids).toEqual(ALL);
    expect(analyticsEnv({ GOOGLE_ANALYTICS_ID: " G-TEST123456\n", MICROSOFT_CLARITY_ID: "", AHREFS_ANALYTICS_ID: "  " }).ids).toEqual({
      GOOGLE_ANALYTICS_ID: "G-TEST123456",
    });
  });
});

describe("the analytics a build turns on", () => {
  it("is none by default", () => expect(realSite().content.analytics).toBeUndefined());
  it("is none without SITE_ANALYTICS=on, whatever the ids are", () => expect(load(ALL, { on: false })).toBeUndefined());
  it("is none when on with no ids", () => expect(load({})).toBeUndefined());

  it("carries all five, with the cloud role and note from site.yml", () => {
    expect(load(ALL)).toEqual({
      ahrefsKey: "ahrefs-test-key",
      cloudflareToken: "0123456789abcdef0123456789abcdef",
      ga4Id: "G-TEST123456",
      clarityId: "abc123test",
      appInsights: { connectionString: ALL.AZURE_APPINSIGHTS_CONNECTION_STRING, cloudRole: "slingshot-site" },
      privacyNote:
        "Analytics on this site are only for seeing how it's used and what's broken: visits, clicks, errors and session recordings. No ads, and your data is never sold. You can change your choice at any time.\n" +
        "[Privacy](https://www.andrewconnell.com/pages/privacy-policy/) [Cookie Preferences](https://www.andrewconnell.com/#cookie-preferences)",
    });
  });

  const keys: Record<(typeof ANALYTICS_VARIABLES)[number], keyof Analytics> = {
    AHREFS_ANALYTICS_ID: "ahrefsKey",
    AZURE_APPINSIGHTS_CONNECTION_STRING: "appInsights",
    CLOUDFLARE_WEB_ANALYTICS_TOKEN: "cloudflareToken",
    GOOGLE_ANALYTICS_ID: "ga4Id",
    MICROSOFT_CLARITY_ID: "clarityId",
  };
  it.each(ANALYTICS_VARIABLES)("leaves out only the system of an unset %s", (name) => {
    const { [keys[name]]: removed, ...rest } = load(ALL)!;
    expect(removed).toBeDefined();
    expect(load(without(name))).toEqual(rest);
  });

  it.each([
    ["AHREFS_ANALYTICS_ID", 'abcdefgh"i'],
    ["AZURE_APPINSIGHTS_CONNECTION_STRING", "xxx"],
    ["AZURE_APPINSIGHTS_CONNECTION_STRING", "InstrumentationKey=xxx;IngestionEndpoint=https://ingest.example.com/"],
    ["AZURE_APPINSIGHTS_CONNECTION_STRING", "InstrumentationKey=11111111-1111-1111-1111-111111111111"],
    // the consent script matches the key's name by case, and would drop this one silently
    ["AZURE_APPINSIGHTS_CONNECTION_STRING", "instrumentationkey=11111111-1111-1111-1111-111111111111;ingestionendpoint=https://ingest.example.com/"],
    ["CLOUDFLARE_WEB_ANALYTICS_TOKEN", "not-hex"],
    ["GOOGLE_ANALYTICS_ID", "UA-1234-1"],
    ["GOOGLE_ANALYTICS_ID", "G-test"],
    ["MICROSOFT_CLARITY_ID", "ABC 123"],
  ])("fails the build on a malformed %s: %s", (name, value) => {
    expect(() => load({ ...ALL, [name]: value })).toThrow(ContentError);
    expect(() => load({ ...ALL, [name]: value })).toThrow(new RegExp(`^${name} must be `));
  });
});

it("accepts a connection string with the parts Azure adds", () => {
  const full = "InstrumentationKey=ABCDEF01-1111-1111-1111-111111111111;IngestionEndpoint=https://ingest.example.com/;LiveEndpoint=https://live.example.com/;ApplicationId=22222222-2222-2222-2222-222222222222";
  expect(load({ AZURE_APPINSIGHTS_CONNECTION_STRING: full })?.appInsights?.connectionString).toBe(full);
});

describe("the analytics block in site.yml", () => {
  const BLOCK = /\nanalytics:\n(?: {2}.*\n|\n)*/;

  it("is optional while no id is set", () => {
    const c = contentCopy();
    c.edit("content/site.yml", BLOCK, "\n");
    expect(load({}, { root: c.root })).toBeUndefined();
  });

  it("is required once an id is set, so the page never runs analytics it does not name", () => {
    const c = contentCopy();
    c.edit("content/site.yml", BLOCK, "\n");
    expect(() => load(ALL, { root: c.root })).toThrow(/analytics is missing/);
  });

  // checked with analytics off too, so a mistake fails the pull request
  it.each<[string, string | RegExp, string, RegExp]>([
    ["an id, which belongs in a repo variable", "  cloudRole:", "  ahrefsKey: k\n  cloudRole:", /analytics has unknown key: ahrefsKey/],
    ["no cloud role", / {2}cloudRole: .*\n/, "", /analytics\.cloudRole must be/],
    ["a bad cloud role", /cloudRole: .*/, "cloudRole: Zone Keeper", /analytics\.cloudRole must be/],
    ["no privacy note", / {2}privacyNote: .*\n(?: {4}.*\n|\n)*/, "", /analytics\.privacyNote must be a non-empty string/],
  ])("fails the build on %s", (_, from, to, message) => {
    const c = contentCopy();
    c.edit("content/site.yml", from, to);
    expect(() => load({}, { on: false, root: c.root })).toThrow(message);
  });
});

/** The real site with the given analytics, for the tag matrix. */
function siteWith(analytics: Omit<Analytics, "privacyNote">): SiteData {
  const real = realSite();
  return { ...real, content: { ...real.content, analytics: { ...analytics, privacyNote: "n" } } };
}

const AHREFS = `<script src="https://analytics.ahrefs.com/analytics.js" data-key="ahrefs-test-key" async></script>`;
const CLOUDFLARE = `<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{&quot;token&quot;:&quot;0123456789abcdef0123456789abcdef&quot;}'></script>`;
const CONSENT = `<script async src="https://www.andrewconnell.com/shared/v1/consent.js"`;

describe("analytics tags", () => {
  it("are absent from a build with analytics off", () => {
    expect(analyticsTags(realSite())).toEqual([]);
    expect(renderHead(realSite())).not.toMatch(/analytics\.js|beacon|consent\.js/);
  });

  it("are the two cookieless tags and the consent script, for all five ids", () => {
    const tags = analyticsTags(site(ALL));
    expect(tags).toEqual([
      AHREFS,
      CLOUDFLARE,
      `${CONSENT} data-ga4="G-TEST123456" data-clarity="abc123test" data-appinsights="InstrumentationKey=11111111-1111-1111-1111-111111111111;IngestionEndpoint=https://ingest.example.com/" data-role="slingshot-site"></script>`,
    ]);
    for (const tag of tags) expect(renderHead(site(ALL))).toContain(tag);
  });

  it.each<[string, Omit<Analytics, "privacyNote">, string]>([
    ["Ahrefs", { ahrefsKey: "ahrefs-test-key" }, AHREFS],
    ["Cloudflare", { cloudflareToken: "0123456789abcdef0123456789abcdef" }, CLOUDFLARE],
    ["GA4", { ga4Id: "G-TEST123456" }, `${CONSENT} data-ga4="G-TEST123456"></script>`],
    ["Clarity", { clarityId: "abc123test" }, `${CONSENT} data-clarity="abc123test"></script>`],
    ["App Insights", { appInsights: { connectionString: "cs", cloudRole: "r" } }, `${CONSENT} data-appinsights="cs" data-role="r"></script>`],
  ])("are only its own for %s alone", (_, analytics, tag) => {
    expect(analyticsTags(siteWith(analytics))).toEqual([tag]);
  });

  it("escape a value the loader would refuse", () => {
    const tags = analyticsTags(siteWith({ ahrefsKey: `a"><x`, cloudflareToken: `'><x`, clarityId: `"><x` })).join("\n");
    expect(tags).toContain(`data-key="a&quot;&gt;&lt;x"`);
    expect(tags).toContain(`&#39;&gt;&lt;x`);
    expect(tags).toContain(`data-clarity="&quot;&gt;&lt;x"`);
  });
});

describe("the privacy note in index.md", () => {
  it("is absent with analytics off, and one last line with them on", () => {
    expect(renderMarkdown(realSite())).not.toContain("Cookie Preferences");
    expect(renderMarkdown(site(ALL)).trimEnd().split("\n").at(-1)).toMatch(
      /^Analytics on this site .* at any time\. \[Privacy\]\(https:\/\/www\.andrewconnell\.com\/pages\/privacy-policy\/\) \[Cookie Preferences\]\(https:\/\/www\.andrewconnell\.com\/#cookie-preferences\)$/,
    );
  });
});
