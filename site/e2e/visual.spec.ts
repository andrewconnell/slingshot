import { expect, test } from "@playwright/test";
import { openPage, type Scheme } from "./helpers";

for (const scheme of ["light", "dark"] as Scheme[]) {
  test(`full page, ${scheme}`, async ({ page }) => {
    await openPage(page, scheme);
    // tools/test-visual.mts builds with SITE_VERSION=v0.0.0 so releases change no baseline
    await expect(page.locator("header").getByText("v0.0.0"), "build with npm run test:visual, not a plain build").toBeVisible({
      visible: !page.viewportSize() || page.viewportSize()!.width >= 640,
    });
    await expect(page).toHaveScreenshot(`home-${scheme}.png`, { fullPage: true });
  });
}
