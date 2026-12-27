// Slingshot-specific: takes the page's screenshot,
// content/images/stats-{light,dark}.png. It loads the real stats view,
// the one the admin Worker serves, in the Playwright browser and plays
// the MCP Apps host for it: it answers ui/initialize with a theme, then
// sends the example data below as the get_stats result.
//
//   npm run screenshot    (then commit content/images/stats-*.png)
//
// Run by hand, never in CI. It needs `npm install` in the repo's root,
// because the npm script builds the view first. The view uses the
// system's font, so retake both images on one machine.
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { type Browser, chromium } from "playwright-core";

const root = join(import.meta.dirname, "..");
const VIEWS = join(root, "..", "packages", "admin", "src", "mcp", "apps", "views.gen.ts");
const WIDTH = 760;
/** The padding of the view's #app. */
const PADDING = 12;

type Theme = "light" | "dark";

const FROM = "2026-11-03";
/** Clicks per day from FROM on: a launch week, then a second mention. */
const CLICKS = [
  212, 186, 131, 74, 31, 28, 69, 64, 58, 49, 37, 14, 12, 41, 96,
  72, 43, 29, 11, 9, 30, 28, 22, 9, 12, 7, 8, 26, 24, 21,
];
const daily = CLICKS.map((edge, i) => ({
  date: new Date(Date.parse(`${FROM}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10),
  edge,
  shortio: 0,
}));
const clicks = CLICKS.reduce((total, n) => total + n, 0);

const rows = (values: Record<string, number>) => Object.entries(values).map(([value, clicks]) => ({ value, clicks }));

/** A get_stats result for one link. Every number and name is made up. */
export const EXAMPLE_STATS = {
  subject: { kind: "link", id: "00000000-0000-4000-8000-000000000001", shortUrl: "https://go.example.com/launch" },
  from: FROM,
  to: daily.at(-1)!.date,
  totals: { clicks, edge: clicks, shortio: 0 },
  daily,
  cutovers: [],
  breakdowns: {
    country: rows({ US: 702, GB: 243, DE: 198, CA: 171, NL: 139 }),
    referrer_host: rows({ "www.example.com": 765, "": 688 }),
    browser: rows({ Chrome: 781, Safari: 436, Edge: 118, Firefox: 97, Other: 21 }),
    os: rows({ macOS: 463, Windows: 441, iOS: 318, Android: 176, Linux: 55 }),
    device_class: rows({ desktop: 959, mobile: 459, tablet: 35 }),
  },
  importedBreakdowns: { country: [], referrer_host: [], browser: [], os: [], device_class: [] },
};

async function statsView(): Promise<string> {
  if (!existsSync(VIEWS)) throw new Error(`${VIEWS} not found; run npm install in the repo's root, then npm run screenshot`);
  // a computed path, so the type-check does not need the generated file
  const module = (await import(pathToFileURL(VIEWS).href)) as { VIEW_HTML?: Record<string, unknown> };
  const view = module.VIEW_HTML?.stats;
  if (typeof view !== "string") throw new Error(`${VIEWS} has no stats view`);
  return view;
}

async function capture(browser: Browser, view: string, theme: Theme): Promise<Buffer> {
  const page = await browser.newPage({
    viewport: { width: WIDTH, height: 1600 },
    deviceScaleFactor: 2,
    colorScheme: theme,
    locale: "en-US",
    timezoneId: "UTC",
  });
  await page.setContent('<!doctype html><style>body{margin:0}iframe{display:block;width:100%;height:1600px;border:0}</style><iframe scrolling="no" sandbox="allow-scripts"></iframe>');
  await page.evaluate(
    ({ view, theme, stats }) => {
      const frame = document.querySelector("iframe")!;
      const send = (message: object) => frame.contentWindow!.postMessage({ jsonrpc: "2.0", ...message }, "*");
      window.addEventListener("message", ({ source, data }) => {
        if (source !== frame.contentWindow) return;
        if (data.method === "ui/initialize") {
          const result = {
            protocolVersion: data.params.protocolVersion,
            hostInfo: { name: "screenshot", version: "1" },
            hostCapabilities: {},
            hostContext: { theme },
          };
          send({ id: data.id, result });
        } else if (data.method === "ui/notifications/initialized") {
          send({ method: "ui/notifications/tool-result", params: { content: [], structuredContent: stats } });
        }
      });
      frame.srcdoc = view;
    },
    { view, theme, stats: EXAMPLE_STATS },
  );
  const frame = page.frameLocator("iframe");
  await frame.locator("svg.chart, .error").first().waitFor({ timeout: 10_000 });
  const error = frame.locator(".error").first();
  if ((await error.count()) > 0) throw new Error(`the view shows an error: ${await error.innerText()}`);
  if ((await frame.locator("html").getAttribute("data-theme")) !== theme) throw new Error(`the view is not in the ${theme} theme`);
  const table = await frame.locator("table").first().boundingBox();
  if (!table) throw new Error("the view shows no table");
  // The frame ends with the first table; the next one follows with no
  // gap. Below it, the page adds the view's own padding and color.
  const end = Math.floor(table.y + table.height);
  const background = await frame.locator("body").evaluate((body) => getComputedStyle(body).backgroundColor);
  await page.evaluate(
    ({ end, background }) => {
      document.querySelector("iframe")!.style.height = `${end}px`;
      document.body.style.background = background;
    },
    { end, background },
  );
  const png = await page.screenshot({ clip: { x: 0, y: 0, width: WIDTH, height: end + PADDING }, animations: "disabled" });
  await page.close();
  return png;
}

async function main(): Promise<void> {
  const view = await statsView();
  const browser = await chromium.launch();
  try {
    for (const theme of ["light", "dark"] as const) {
      const png = await capture(browser, view, theme);
      const out = join(root, "content", "images", `stats-${theme}.png`);
      writeFileSync(out, png);
      console.log(`wrote ${out} (${png.readUInt32BE(16)}x${png.readUInt32BE(20)}, ${(png.length / 1024).toFixed(1)} KB)`);
    }
  } finally {
    await browser.close();
  }
}

if (import.meta.main) {
  main().catch((err: unknown) => {
    console.error(`screenshot: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
