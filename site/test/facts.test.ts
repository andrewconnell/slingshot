// Slingshot-specific: the site's claims checked against the repository it
// ships from. A project that copies site/ replaces this file with its own.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadSite } from "../src/content/load.ts";
import { SITE_ROOT } from "./helpers.ts";

describe("the site agrees with the repository", () => {
  it("shows the version in the root package.json", () => {
    const pkg = JSON.parse(readFileSync(join(SITE_ROOT, "..", "package.json"), "utf8")) as { version: string };
    expect(loadSite({ root: SITE_ROOT }).content.product.version).toBe(`v${pkg.version}`);
  });
});
