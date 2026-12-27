// The analytics build: the page as the Pages deploy builds it, with
// SITE_ANALYTICS=on and the real site.yml values (npm run
// build:analytics-test, served on its own port by playwright.config.ts).
// No request leaves the machine: every third-party host is blocked, and
// Ahrefs' analytics.js is replaced by a stub that records events. The
// visual baselines are never taken from this build.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { ANALYTICS_TEST_PORT } from "../tools/test-visual/lib.mts";
import { openPage } from "./helpers";

test.use({ baseURL: `http://127.0.0.1:${ANALYTICS_TEST_PORT}` });

/** Blocks every outside request and stubs Ahrefs' analytics.js. */
async function stubAnalytics(context: BrowserContext): Promise<{ blocked: string[]; ahrefs: string[] }> {
  const blocked: string[] = [];
  const ahrefs: string[] = [];
  // registered first, so the specific route below wins
  await context.route(/^https?:\/\/(?!127\.0\.0\.1[:/])/, (route) => {
    blocked.push(route.request().url());
    return route.abort("blockedbyclient");
  });
  await context.route("https://analytics.ahrefs.com/**", (route) => {
    ahrefs.push(route.request().url());
    return route.fulfill({
      contentType: "text/javascript",
      body: "window.__ahrefs = []; window.AhrefsAnalytics = { sendEvent: function () { window.__ahrefs.push([].slice.call(arguments)); } };",
    });
  });
  return { blocked, ahrefs };
}

const ahrefsEvents = (page: Page) => page.evaluate(() => (window as unknown as { __ahrefs?: unknown[] }).__ahrefs);

async function storageKeys(page: Page): Promise<{ local: string[]; session: string[] }> {
  return page.evaluate(() => ({ local: Object.keys(localStorage), session: Object.keys(sessionStorage) }));
}

test("emits the Ahrefs tag and the footer note", async ({ page, context }) => {
  await stubAnalytics(context);
  await openPage(page, "light");
  await expect(page.locator('script[src="https://analytics.ahrefs.com/analytics.js"]')).toHaveAttribute("data-key", "aDWE4nl0R5UehB//S89OJA");
  await expect(page.locator("footer")).toContainText("counts visits without cookies");
});

test("copy, theme and link clicks send Ahrefs events, and nothing lands on the device", async ({ page, context, browserName }) => {
  test.skip(browserName !== "chromium", "clipboard permissions are chromium-only");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const { ahrefs } = await stubAnalytics(context);
  await openPage(page, "light");
  await expect.poll(() => ahrefsEvents(page)).toEqual([]);
  expect(ahrefs).toEqual(["https://analytics.ahrefs.com/analytics.js"]);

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

  expect(await context.cookies()).toEqual([]);
  expect(await page.evaluate(() => document.cookie)).toBe("");
  // the theme pick is the page's own, not the analytics'
  expect(await storageKeys(page)).toEqual({ local: ["theme"], session: [] });
});

test("sets nothing on the device for a visit that only reads", async ({ page, context }) => {
  await stubAnalytics(context);
  await openPage(page, "dark");
  await expect.poll(() => ahrefsEvents(page)).toEqual([]);
  expect(await context.cookies()).toEqual([]);
  expect(await storageKeys(page)).toEqual({ local: [], session: [] });
});

test("the footer note passes the accessibility scan", async ({ page, context }) => {
  await stubAnalytics(context);
  await openPage(page, "dark");
  const results = await new AxeBuilder({ page }).include("footer").withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"]).analyze();
  expect(results.violations.map((v) => v.id)).toEqual([]);
});
