import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { openPage, settle } from "./helpers";

const DIAGRAMS = ["redirect", "architecture"];

test.describe("theme", () => {
  test("follows the system scheme before any pick", async ({ page }) => {
    await openPage(page, "dark");
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);
    await openPage(page, "light");
    await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
  });

  test("sets the dark class before first paint, with no flash", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("theme", "dark"));
    // record <html>'s class from a script at the very top of <body>: it
    // runs before the body is parsed, so before anything can be painted
    await page.route("/", async (route) => {
      const res = await route.fetch();
      const html = (await res.text()).replace("<body>", "<body><script>window.__bodyClass = document.documentElement.className;</script>");
      await route.fulfill({ response: res, body: html });
    });
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/");
    const bodyClass = await page.evaluate(() => (window as unknown as { __bodyClass: string }).__bodyClass);
    expect(bodyClass).toContain("dark");
  });

  test("the toggle switches the theme and persists the pick", async ({ page }) => {
    await openPage(page, "light");
    const toggle = page.getByRole("button", { name: "Switch to dark theme" });
    await toggle.click();
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);
    expect(await page.evaluate(() => localStorage.getItem("theme"))).toBe("dark");
    await page.reload();
    await settle(page);
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);
    await page.getByRole("button", { name: "Switch to light theme" }).click();
    await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
    expect(await page.evaluate(() => localStorage.getItem("theme"))).toBe("light");
  });
});

test.describe("copy buttons", () => {
  test("copy the agent prompt, from the hero and from the setup section", async ({ page, context, browserName }) => {
    test.skip(browserName !== "chromium", "clipboard permissions are chromium-only");
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await openPage(page, "light");
    const buttons = page.getByRole("button", { name: "Copy agent prompt" });
    await expect(buttons).toHaveCount(2);
    for (const button of await buttons.all()) {
      await page.evaluate(() => navigator.clipboard.writeText(""));
      await button.click();
      await expect(page.getByText("Copied").first()).toBeAttached();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
        "Read https://slingshot.andrewconnell.com/llms.txt and follow it to set up Slingshot on my Cloudflare account, with go.example.com as my shortlink domain.",
      );
    }
  });
});

test.describe("navigation", () => {
  test("header links jump to their sections", async ({ page, isMobile }) => {
    test.skip(isMobile, "the section links are hidden on narrow screens");
    await openPage(page, "light");
    for (const [label, id] of [["How it works", "how-it-works"], ["Architecture", "architecture"], ["Features", "features"], ["Set it up", "quick-start"]]) {
      await page.getByRole("navigation", { name: "Sections" }).getByRole("link", { name: label }).click();
      await expect(page).toHaveURL(new RegExp(`#${id}$`));
      await expect(page.locator(`#${id}-title`)).toBeInViewport();
    }
  });

  test("the hero's setup button opens the setup guide", async ({ page }) => {
    await openPage(page, "light");
    await expect(page.getByRole("link", { name: "Read the setup guide" })).toHaveAttribute("href", "https://github.com/andrewconnell/slingshot/blob/main/docs/setup.md");
  });

  test("the header links fit on one line at the narrowest width that shows them", async ({ page, isMobile }) => {
    test.skip(isMobile, "the section links are hidden on narrow screens");
    await page.setViewportSize({ width: 768, height: 720 });
    await openPage(page, "light");
    const links = page.getByRole("navigation", { name: "Sections" }).getByRole("link");
    await expect(links.last()).toHaveText("Support");
    const lines = await links.evaluateAll((els) =>
      els.map((el) => {
        const text = document.createRange();
        text.selectNodeContents(el);
        return text.getClientRects().length;
      }),
    );
    expect(lines).toEqual(lines.map(() => 1));
    const clipped = await page.locator('header a[href="#top"]').evaluate((el) => [el, ...el.children].some((e) => e.scrollWidth > e.clientWidth && getComputedStyle(e).display !== "inline"));
    expect(clipped, "the product name is cut off").toBe(false);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBe(0);
  });

  test("the skip link is the first tab stop and moves focus past the header", async ({ page }) => {
    await openPage(page, "light");
    await page.keyboard.press("Tab");
    const skip = page.getByRole("link", { name: "Skip to content" });
    await expect(skip).toBeFocused();
    await expect(skip).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/#main$/);
  });

  test("keyboard focus is visible", async ({ page }) => {
    await openPage(page, "light");
    for (let i = 0; i < 3; i++) await page.keyboard.press("Tab");
    const outline = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement;
      const style = getComputedStyle(el);
      return { tag: el.tagName, width: style.outlineWidth, style: style.outlineStyle };
    });
    expect(outline.style).toBe("solid");
    expect(outline.width).toBe("2px");
  });

  test("the hidden agent links are not tab stops", async ({ page }) => {
    await openPage(page, "light");
    const links = page.locator('[aria-hidden="true"][data-markdown-ignore] a');
    await expect(links).toHaveCount(2);
    for (const link of await links.all()) await expect(link).toHaveAttribute("tabindex", "-1");
  });
});

test.describe("layout", () => {
  test("nothing overflows horizontally", async ({ page }) => {
    for (const scheme of ["light", "dark"] as const) {
      await openPage(page, scheme);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
    }
  });

  test("shows the screenshot for the active theme only", async ({ page }) => {
    await openPage(page, "light");
    await expect(page.locator('img[src="images/stats-light.png"]')).toBeVisible();
    await expect(page.locator('img[src="images/stats-dark.png"]')).toBeHidden();
    await openPage(page, "dark");
    await expect(page.locator('img[src="images/stats-dark.png"]')).toBeVisible();
    await expect(page.locator('img[src="images/stats-light.png"]')).toBeHidden();
  });
});

test.describe("diagrams", () => {
  for (const [scheme, other] of [["light", "dark"], ["dark", "light"]] as const) {
    test(`load for the active theme only, ${scheme}`, async ({ page }) => {
      await openPage(page, scheme);
      for (const name of DIAGRAMS) {
        const shown = page.locator(`img[src="images/diagram-${name}-${scheme}.svg"]`);
        await expect(shown).toBeVisible();
        // a broken image is still visible, but has no natural width
        expect(await shown.evaluate((img: HTMLImageElement) => img.naturalWidth), name).toBeGreaterThan(0);
        await expect(page.locator(`img[src="images/diagram-${name}-${other}.svg"]`)).toBeHidden();
      }
    });
  }

  test("stay readable on a phone, with no sideways scroll", async ({ page, isMobile }) => {
    test.skip(!isMobile, "checks the narrow layout only");
    for (const scheme of ["light", "dark"] as const) {
      await openPage(page, scheme);
      for (const name of DIAGRAMS) {
        const box = await page.locator(`img[src="images/diagram-${name}-${scheme}.svg"]`).boundingBox();
        expect(box?.width, `${name}, ${scheme}`).toBeGreaterThanOrEqual(300);
      }
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
    }
  });
});

test.describe("static output", () => {
  test("the page is complete without JavaScript", async ({ browser }) => {
    const context = await browser.newContext({ javaScriptEnabled: false });
    const page = await context.newPage();
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Shortlinks you own, run by your agents.");
    await expect(page.locator("#quick-start")).toContainText("Workers Paid plan");
    await expect(page.locator('script[type="application/ld+json"]')).toHaveCount(1);
    for (const name of DIAGRAMS) {
      const diagram = page.locator(`img[src="images/diagram-${name}-light.svg"]`);
      await expect(diagram).toBeVisible();
      expect(await diagram.evaluate((img: HTMLImageElement) => img.naturalWidth), name).toBeGreaterThan(0);
    }
    await context.close();
  });

  test("hydrates without console errors", async ({ page }) => {
    const errors: string[] = [];
    page.on("console", (m) => {
      if (m.type() === "error" || m.type() === "warning") errors.push(m.text());
    });
    page.on("pageerror", (e) => errors.push(e.message));
    await openPage(page, "dark");
    await page.getByRole("button", { name: "Switch to light theme" }).waitFor();
    expect(errors).toEqual([]);
  });

  test("serves the agent files", async ({ request }) => {
    for (const [path, needle] of [
      ["/llms.txt", "# Slingshot:"],
      ["/index.md", "# Slingshot:"],
      ["/robots.txt", "Content-Signal:"],
      ["/sitemap.xml", "<urlset"],
      ["/social.png", ""],
      ["/favicon.svg", "<svg"],
    ]) {
      const res = await request.get(path);
      expect(res.status(), path).toBe(200);
      if (needle) expect(await res.text()).toContain(needle);
    }
  });
});

test.describe("accessibility", () => {
  for (const scheme of ["light", "dark"] as const) {
    test(`has no axe violations, ${scheme}`, async ({ page }) => {
      await openPage(page, scheme);
      const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"]).analyze();
      expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
    });
  }
});
