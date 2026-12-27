import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { imageSize, pngSize, svgSize } from "../src/content/image-size.ts";
import { SITE_ROOT } from "./helpers.ts";

describe("image sizes", () => {
  it("reads a PNG's IHDR", () => {
    expect(pngSize(readFileSync(join(SITE_ROOT, "public/social.png")), "social.png")).toEqual({ width: 1200, height: 630 });
  });

  it("rejects a file that is not a PNG", () => {
    expect(() => pngSize(new TextEncoder().encode("not a png at all, really"), "x.png")).toThrow(/x.png: not a PNG file/);
  });

  it("reads SVG width and height, with or without px", () => {
    expect(svgSize('<svg width="32" height="16.4px">', "a.svg")).toEqual({ width: 32, height: 16 });
  });

  it("falls back to the SVG viewBox", () => {
    expect(svgSize('<svg viewBox="0 0 120,24">', "a.svg")).toEqual({ width: 120, height: 24 });
    expect(imageSize(readFileSync(join(SITE_ROOT, "public/favicon.svg")), "favicon.svg")).toEqual({ width: 32, height: 32 });
  });

  it.each([
    ["no svg element", "<html/>", /no <svg> element/],
    ["no size at all", "<svg>", /needs width and height, or a viewBox/],
  ])("rejects an SVG with %s", (_, text, message) => {
    expect(() => svgSize(text, "a.svg")).toThrow(message);
  });

  it("rejects other formats", () => {
    expect(() => imageSize(new Uint8Array(), "a.jpg")).toThrow(/images must be .png or .svg/);
  });
});
