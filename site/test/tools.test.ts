import { describe, expect, it } from "vitest";
import { contentType, resolvePath } from "../tools/serve.mts";
import { analyticsTestEnv, ANALYTICS_TEST_DIST, ANALYTICS_TEST_IDS, dockerRunArgs, parseArgs, playwrightImage, playwrightTestArgs, prefixer } from "../tools/test-visual/lib.mts";
import { analyticsEnv } from "../src/content/load.ts";
import { render } from "../src/entry-server";
import { realSite } from "./helpers";

describe("test-visual parseArgs", () => {
  it("reads the platform, --update and --no-build, and passes the rest through", () => {
    expect(parseArgs(["--platform", "linux", "--update", "--no-build", "--reporter=blob,list", "-g", "x"])).toEqual({
      platform: "linux",
      update: true,
      build: false,
      playwrightArgs: ["--reporter=blob,list", "-g", "x"],
    });
    expect(parseArgs(["--platform=both", "--", "--update"])).toEqual({ platform: "both", update: false, build: true, playwrightArgs: ["--update"] });
  });

  it.each([[[]], [["--platform", "windows"]], [["--platform"]]])("rejects a missing or unknown platform: %j", (argv) => {
    expect(() => parseArgs(argv)).toThrow(/--platform must be darwin, linux or both/);
  });
});

describe("test-visual playwrightImage", () => {
  it("picks the image for the exact version", () => {
    expect(playwrightImage({ devDependencies: { "@playwright/test": "1.61.1" } })).toBe("mcr.microsoft.com/playwright:v1.61.1-noble");
    expect(playwrightImage({ dependencies: { "@playwright/test": "1.2.3" } })).toBe("mcr.microsoft.com/playwright:v1.2.3-noble");
  });

  it.each([[{ devDependencies: { "@playwright/test": "^1.61.1" } }], [{}], [null]])("rejects a range or a missing version", (pkg) => {
    expect(() => playwrightImage(pkg)).toThrow(/must be an exact X.Y.Z version/);
  });

  it("matches the version this package pins", async () => {
    const pkg = (await import("../package.json", { with: { type: "json" } })).default;
    expect(playwrightImage(pkg)).toBe(`mcr.microsoft.com/playwright:v${pkg.devDependencies["@playwright/test"]}-noble`);
  });
});

describe("test-visual playwrightTestArgs", () => {
  it("adds --update-snapshots only when asked and not already given", () => {
    const base = ["playwright", "test", "--config", "e2e/playwright.config.ts"];
    expect(playwrightTestArgs({ update: false, extra: [] })).toEqual(base);
    expect(playwrightTestArgs({ update: true, extra: [] })).toEqual([...base, "--update-snapshots"]);
    expect(playwrightTestArgs({ update: true, extra: ["--update-snapshots=all"] })).toEqual([...base, "--update-snapshots=all"]);
  });
});

describe("test-visual dockerRunArgs", () => {
  const input = { siteRoot: "/repo/site", image: "img", uid: 501, gid: 20, env: {}, testArgs: ["playwright", "test"] };

  it("mounts the site folder at /work and runs the tests in the image", () => {
    expect(dockerRunArgs({ ...input, hostPlatform: "darwin" })).toEqual(["run", "--rm", "--ipc=host", "-v", "/repo/site:/work", "-w", "/work", "img", "npx", "playwright", "test"]);
  });

  it("runs as the host user on a Linux host, and forwards CI", () => {
    const args = dockerRunArgs({ ...input, hostPlatform: "linux", env: { CI: "true" } });
    expect(args).toContain("501:20");
    expect(args).toContain("HOME=/tmp");
    expect(args).toContain("CI=true");
  });
});

describe("test-visual prefixer", () => {
  it("tags whole lines and holds a partial one for the next chunk", () => {
    const p = prefixer("linux");
    expect(p("a\nb")).toBe("[linux] a\n");
    expect(p("c\n")).toBe("[linux] bc\n");
  });
});

describe("serve", () => {
  it("maps paths into the root and refuses to leave it", () => {
    expect(resolvePath("/site/dist", "/")).toBe("/site/dist/index.html");
    expect(resolvePath("/site/dist", "/images/a%20b.png?x=1")).toBe("/site/dist/images/a b.png");
    expect(resolvePath("/site/dist", "/../../etc/passwd")).toBe("/site/dist/etc/passwd");
    expect(resolvePath("/site/dist", "/%2e%2e/secret")).toBe("/site/dist/secret");
    expect(resolvePath("/site/dist", "/a%2F..%2F..%2Fsecret")).toBeNull();
    expect(resolvePath("/site/dist", "/a%2F..%2F..%2Fdist-evil/x")).toBeNull();
  });

  it("sends the agent files with text types", () => {
    expect(contentType("index.md")).toBe("text/markdown; charset=utf-8");
    expect(contentType("llms.txt")).toBe("text/plain; charset=utf-8");
    expect(contentType("x.bin")).toBe("application/octet-stream");
  });
});

describe("entry-server", () => {
  it("renders the page for prerendering", () => {
    const html = render(realSite().content);
    expect(html).toContain('id="hero-title"');
    expect(html).toContain("Shortlinks you own, run by your agents.");
  });
});

describe("analyticsTestEnv", () => {
  it("turns analytics on with placeholder ids, into its own folder", () => {
    const env = analyticsTestEnv();
    expect(env.SITE_DIST).toBe(ANALYTICS_TEST_DIST);
    expect(env.SITE_VERSION).toBe("v0.0.0");
    expect(analyticsEnv(env)).toEqual({ on: true, ids: ANALYTICS_TEST_IDS });
  });
});
