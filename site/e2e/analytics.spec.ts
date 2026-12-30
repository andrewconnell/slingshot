// The analytics build: the page as the Pages deploy builds it, with
// SITE_ANALYTICS=on and placeholder ids (npm run build:analytics-test,
// served on its own port by playwright.config.ts). The visual baselines
// are never taken from it.
//
// The page is served under its real host name, because the shared consent
// script does nothing on any other. That script is the live one from
// www.andrewconnell.com, so these tests cover the contract the deployed
// page depends on, and need a network. Nothing else leaves the machine:
// Ahrefs is a stub, www's answers are written here, and every other
// request (the consent log, GA4, Clarity, App Insights) is recorded and
// aborted.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page, type Route } from "@playwright/test";
import { ANALYTICS_TEST_IDS, ANALYTICS_TEST_PORT } from "../tools/test-visual/lib.mts";
import { openPage } from "./helpers";

const SITE = "https://slingshot.andrewconnell.com";
const WWW = "https://www.andrewconnell.com";
const CONSENT_SCRIPT = `${WWW}/shared/v1/consent.js`;
const CONSENT_LOG = `${WWW}/api/consent-log`;
const GA4 = `https://www.googletagmanager.com/gtag/js?id=${ANALYTICS_TEST_IDS.GOOGLE_ANALYTICS_ID}`;
const CLARITY = `https://www.clarity.ms/tag/${ANALYTICS_TEST_IDS.MICROSOFT_CLARITY_ID}`;
const PREFERENCES = `${WWW}/#cookie-preferences`;

test.use({ baseURL: SITE, serviceWorkers: "block" });

interface Options {
  /** The visitor's region, as www reports it. */
  region: "eu" | "row";
  /** Answers the request for consent.js instead of the live site. */
  consentScript?: (route: Route) => Promise<void>;
}

/** Requests aborted because no test may make them, in order. */
let blocked: string[];
let pageErrors: string[];

test.beforeEach(({ page }) => {
  blocked = [];
  pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
});

test.afterEach(async ({ context }) => {
  await context.unrouteAll({ behavior: "ignoreErrors" });
  expect(pageErrors).toEqual([]);
});

async function serve(context: BrowserContext, { region, consentScript }: Options): Promise<void> {
  // registered first, so every specific route below wins
  await context.route("**/*", (route) => {
    blocked.push(route.request().url());
    return route.abort("blockedbyclient");
  });
  await context.route(`${SITE}/**`, async (route) => {
    const { pathname } = new URL(route.request().url());
    await route.fulfill({ response: await route.fetch({ url: `http://127.0.0.1:${ANALYTICS_TEST_PORT}${pathname}` }) });
  });
  await context.route("https://analytics.ahrefs.com/**", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: "window.__ahrefs = []; window.AhrefsAnalytics = { sendEvent: function () { window.__ahrefs.push([].slice.call(arguments)); } };",
    }),
  );
  await context.route(`${WWW}/shared/v1/**`, (route) => route.continue());
  if (consentScript) await context.route(CONSENT_SCRIPT, consentScript);
  await context.route(`${WWW}/api/consent-state`, (route) =>
    route.fulfill({
      headers: { "access-control-allow-origin": SITE, "access-control-allow-credentials": "true" },
      json: { region, record: null, unreadable: false, signedIn: false },
    }),
  );
}

/** A choice made on another andrewconnell.com site. */
async function choose(context: BrowserContext, analytics: boolean): Promise<void> {
  const record = { v: 1, id: "e2e", t: new Date(Date.now() - 60_000).toISOString(), c: { analytics }, d: 1 };
  await context.addCookies([
    { name: "ac_consent", value: encodeURIComponent(JSON.stringify(record)), domain: ".andrewconnell.com", path: "/", secure: true, sameSite: "Lax" },
  ]);
}

/** Waits until the script knows the visitor's state: only then does it take over the event queue. */
const consentReady = (page: Page) => page.waitForFunction(() => window.acSiteEvents !== undefined && !Array.isArray(window.acSiteEvents));

const banner = (page: Page) => page.getByRole("region", { name: "Cookies on this site" });
const vendors = () => blocked.filter((url) => url === GA4 || url === CLARITY).sort();
const ahrefsEvents = (page: Page) => page.evaluate(() => (window as unknown as { __ahrefs?: unknown[] }).__ahrefs);
/** GA4's event commands, as gtag.js would read them. */
const ga4Events = (page: Page) =>
  page.evaluate(() => {
    const layer = (window as unknown as { dataLayer?: ArrayLike<unknown>[] }).dataLayer ?? [];
    return layer.map((command) => Array.from(command)).filter(([command]) => command === "event");
  });

async function consentCookie(context: BrowserContext): Promise<{ domain: string; analytics: unknown } | undefined> {
  const cookie = (await context.cookies()).find((c) => c.name === "ac_consent");
  if (!cookie) return undefined;
  const { c } = JSON.parse(decodeURIComponent(cookie.value)) as { c: { analytics: unknown } };
  return { domain: cookie.domain, analytics: c.analytics };
}

test("an EU visitor who has not chosen sees the banner, with analytics on until they say no", async ({ page, context }) => {
  await serve(context, { region: "eu" });
  await openPage(page, "light");
  await expect(banner(page)).toBeVisible();
  await expect.poll(vendors).toEqual([CLARITY, GA4]);
});

test("a visitor elsewhere sees no banner", async ({ page, context }) => {
  await serve(context, { region: "row" });
  await openPage(page, "light");
  await consentReady(page);
  await expect.poll(vendors).toEqual([CLARITY, GA4]);
  await expect(banner(page)).toHaveCount(0);
});

test("a yes given on another site counts here", async ({ page, context }) => {
  await serve(context, { region: "eu" });
  await choose(context, true);
  await openPage(page, "light");
  await consentReady(page);
  await expect.poll(vendors).toEqual([CLARITY, GA4]);
  await expect(banner(page)).toHaveCount(0);
});

test("a no given on another site counts here", async ({ page, context }) => {
  await serve(context, { region: "eu" });
  await choose(context, false);
  await openPage(page, "light");
  await consentReady(page);
  // App Insights still runs after a no, without cookies: wait for its file
  await expect.poll(() => page.evaluate(() => "acStartAppInsights" in window)).toBe(true);
  expect(vendors()).toEqual([]);
  await expect(banner(page)).toHaveCount(0);
  expect((await context.cookies()).map((c) => c.name)).toEqual(["ac_consent"]);
});

test("a no given here is stored for every site, logged, and kept", async ({ page, context }) => {
  await serve(context, { region: "eu" });
  await openPage(page, "light");
  await banner(page).getByRole("button", { name: /reject/i }).click();
  await expect(banner(page)).toHaveCount(0);
  expect(await consentCookie(context)).toEqual({ domain: ".andrewconnell.com", analytics: false });
  await expect.poll(() => blocked.filter((url) => url === CONSENT_LOG)).toHaveLength(1);

  blocked = [];
  await page.reload();
  await consentReady(page);
  expect(vendors()).toEqual([]);
  await expect(banner(page)).toHaveCount(0);
});

test("Cookie Preferences opens in place", async ({ page, context }) => {
  await serve(context, { region: "row" });
  await openPage(page, "light");
  await consentReady(page);
  await page.getByRole("link", { name: "Cookie Preferences" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(context.pages()).toHaveLength(1);
  expect(new URL(page.url()).origin).toBe(SITE);
});

test("copy, theme and link clicks reach Ahrefs and GA4", async ({ page, context, browserName }) => {
  test.skip(browserName !== "chromium", "clipboard permissions are chromium-only");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await serve(context, { region: "row" });
  await openPage(page, "light");
  await consentReady(page);
  await expect.poll(() => ahrefsEvents(page)).toEqual([]);

  await page.getByRole("button", { name: "Copy agent prompt" }).first().click();
  await expect(page.getByText("Copied").first()).toBeAttached();
  await page.getByRole("button", { name: "Switch to dark theme" }).click();
  // a middle click opens no page here: the GitHub host is blocked
  await page.locator('footer a[href="https://github.com/andrewconnell/slingshot"]').click({ button: "middle" });

  await expect
    .poll(() => ahrefsEvents(page))
    .toEqual([
      ["site/copy_agent_prompt"],
      ["site/theme_toggle", { props: { theme: "dark" } }],
      ["site/outbound_click", { props: { host: "github.com", target: "github" } }],
    ]);
  // GA4 allows no slash in a name, so the script replaces it
  expect(await ga4Events(page)).toEqual([
    ["event", "site_copy_agent_prompt", {}],
    ["event", "site_theme_toggle", { theme: "dark" }],
    ["event", "site_outbound_click", { host: "github.com", target: "github" }],
  ]);
});

test("an event sent before the consent script loads is not lost", async ({ page, context }) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await serve(context, {
    region: "row",
    consentScript: async (route) => {
      await held;
      await route.continue();
    },
  });
  // an async script holds back the load event, so wait for less
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/", { waitUntil: "domcontentloaded" });
  const toggle = page.getByRole("button", { name: "Switch to dark theme" });
  await toggle.click();
  await expect.poll(() => page.evaluate(() => window.acSiteEvents)).toEqual([["site/theme_toggle", { theme: "dark" }]]);

  release();
  await consentReady(page);
  expect(await ga4Events(page)).toEqual([["event", "site_theme_toggle", { theme: "dark" }]]);
});

test("the page works when the consent script cannot load", async ({ page, context }) => {
  await serve(context, { region: "eu", consentScript: (route) => route.abort("connectionrefused") });
  await openPage(page, "light");
  await expect.poll(() => ahrefsEvents(page)).toEqual([]);
  await page.getByRole("button", { name: "Switch to dark theme" }).click();
  await expect.poll(() => ahrefsEvents(page)).toEqual([["site/theme_toggle", { props: { theme: "dark" } }]]);
  await expect(banner(page)).toHaveCount(0);
  expect(vendors()).toEqual([]);
  // the link still reaches the preferences, on www
  await expect(page.getByRole("link", { name: "Cookie Preferences" })).toHaveAttribute("href", PREFERENCES);
});

test("the footer note and the banner pass the accessibility scan", async ({ page, context }) => {
  await serve(context, { region: "eu" });
  await openPage(page, "dark");
  await expect(banner(page)).toBeVisible();
  const results = await new AxeBuilder({ page })
    .include("footer")
    .include("ac-consent")
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"])
    .analyze();
  expect(results.violations.map((v) => v.id)).toEqual([]);
});
