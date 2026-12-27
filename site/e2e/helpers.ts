import type { Page } from "@playwright/test";

export type Scheme = "light" | "dark";

/** Opens the page in a color scheme with no stored pick, and waits for fonts and images. */
export async function openPage(page: Page, scheme: Scheme, path = "/"): Promise<void> {
  await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
  await page.goto(path);
  await settle(page);
}

export async function settle(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(
      [...document.images].map((img) => (img.complete ? null : new Promise((r) => img.addEventListener("load", r, { once: true })))),
    );
  });
}
