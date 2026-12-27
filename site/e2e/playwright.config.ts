import path from "node:path";
import { defineConfig, devices } from "@playwright/test";
import { ANALYTICS_TEST_DIST, ANALYTICS_TEST_PORT } from "../tools/test-visual/lib.mts";

const siteRoot = path.resolve(import.meta.dirname, "..");
// keyed by platform: `npm run test:visual` runs darwin (native) and linux
// (container) at the same time against the same checkout
const buildDir = path.join(siteRoot, ".build", "playwright", process.platform);
const PORT = 4318;

export default defineConfig({
  testDir: ".",
  outputDir: path.join(buildDir, "test-results"),
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  timeout: 60_000,
  // one worker everywhere: screenshots are steadier without contention
  workers: 1,
  reporter: [["html", { open: "never", outputFolder: path.join(buildDir, "report") }], ["list"]],
  expect: {
    toHaveScreenshot: {
      maxDiffPixelRatio: 0.01,
      animations: "disabled",
      caret: "hide",
    },
  },
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    // pinned, so nothing time-dependent follows the host's zone
    timezoneId: "America/New_York",
    locale: "en-US",
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 720 } } },
    { name: "mobile", use: { ...devices["Pixel 5"], viewport: { width: 375, height: 812 } } },
  ],
  // never reuse a server: one left running from another worktree would
  // be adopted and the suite would screenshot a different build
  webServer: [
    {
      // serves the dist/ that tools/test-visual.mts builds before every run
      command: `node tools/serve.mts --port ${PORT}`,
      cwd: siteRoot,
      url: `http://127.0.0.1:${PORT}/`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      // the analytics build (npm run build:analytics-test), for
      // e2e/analytics.spec.ts only
      command: `node tools/serve.mts --port ${ANALYTICS_TEST_PORT} --dir ${ANALYTICS_TEST_DIST}`,
      cwd: siteRoot,
      url: `http://127.0.0.1:${ANALYTICS_TEST_PORT}/`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
