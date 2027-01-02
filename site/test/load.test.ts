import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readIncludes } from "../../scripts/doc-includes.mts";
import { ContentError, fillPlaceholders, imageFile, loadSite } from "../src/content/load.ts";
import { addScreenshot, contentCopy, realSite, SCREENSHOT_BLOCK, SITE_ROOT } from "./helpers.ts";

describe("loadSite with the real content", () => {
  const { content, meta, llms } = realSite();

  it("assembles every section", () => {
    expect(content.product.name).toBe("Slingshot");
    expect(content.howItWorks?.steps).toHaveLength(4);
    expect(content.architecture?.diagram.image.src).toBe("images/diagram-architecture-light.svg");
    expect(content.quickStart?.paths).toEqual({ agent: "Give it to your agent", manual: "Do it yourself" });
    expect(content.features?.items).toHaveLength(6);
    expect(content.quickStart?.steps).toHaveLength(5);
    expect(content.faq?.items).toHaveLength(6);
    expect(content.screenshot?.image).toMatchObject({ src: "images/stats-light.png", srcDark: "images/stats-dark.png" });
    expect(content.agent?.runbook.href).toBe("llms.txt");
    expect(content.usedOn).toBeUndefined();
    expect(meta.software.marketplaceUrl).toBeUndefined();
  });

  it("offers the agent prompt as the hero's only chip, and three buttons", () => {
    expect(content.hero.installCommand).toBeUndefined();
    expect(content.hero.workflowLine).toBeUndefined();
    expect(content.hero.actions.map((a) => [a.label, a.href])).toEqual([
      ["Read the setup guide", "https://github.com/andrewconnell/slingshot/blob/main/docs/setup.md"],
      ["Agent runbook", "llms.txt"],
      ["View on GitHub", "https://github.com/andrewconnell/slingshot"],
    ]);
  });

  it("fills every placeholder", () => {
    const all = JSON.stringify(content) + JSON.stringify(meta) + llms;
    expect(all).not.toMatch(/\{\{\s*[a-z]+\s*\}\}/);
    expect(content.footer.links[0]).toContain("(https://github.com/andrewconnell/slingshot)");
    expect(content.agent?.prompt).toBe(
      "Read https://slingshot.andrewconnell.com/llms.txt and follow it to set up Slingshot on my Cloudflare account, with go.example.com as my shortlink domain.",
    );
  });

  it("reads image sizes from the files", () => {
    const c = contentCopy();
    addScreenshot(c);
    expect(loadSite({ root: c.root }).content.screenshot?.image).toMatchObject({ width: 160, height: 90 });
    expect(meta.socialImage).toMatchObject({ src: "social.png", width: 1200, height: 630 });
  });

  it("uses the version override, else the version in package.json", () => {
    expect(content.product.version).toBe("v9.9.9");
    expect(content.hero.announcement?.label).toBe("v9.9.9 is out. Read the changelog");
    const fromFile = loadSite({ root: SITE_ROOT });
    expect(fromFile.content.product.version).toMatch(/^v\d+\.\d+\.\d+/);
  });

  it("parses quick start code blocks verbatim, without the list indent", () => {
    expect(content.quickStart?.steps.filter((step) => step.code)).toEqual([]);
    const c = contentCopy();
    c.write("content/sections/quick-start.md", `${c.read("content/sections/quick-start.md")}\n1. Last.\n\n    \`\`\`yaml\n    - name: Deploy\n      token: \${{ secrets.TOKEN }}\n    \`\`\`\n`);
    const step = loadSite({ root: c.root }).content.quickStart?.steps.at(-1);
    expect(step?.code).toEqual({ language: "yaml", value: "- name: Deploy\n  token: ${{ secrets.TOKEN }}" });
  });

  it("keeps feature icons from the heading attributes", () => {
    expect(content.features?.items.map((i) => i.icon)).toEqual(["bot", "lock", "layers", "shield", "radar", "download"]);
  });

  it("puts content images under content/ and the rest under public/", () => {
    expect(imageFile("/s", "images/a.png")).toBe("/s/content/images/a.png");
    expect(imageFile("/s", "social.png")).toBe("/s/public/social.png");
  });
});

describe("loadSite with a version in site.yml", () => {
  it("reads versionFrom relative to the site root", () => {
    const c = contentCopy();
    expect(loadSite({ root: c.root }).content.product.version).toBe("v1.2.3");
  });

  it("accepts a literal version and none at all", () => {
    const c = contentCopy();
    c.edit("content/site.yml", "versionFrom: ../package.json", "version: v2.0.0");
    expect(loadSite({ root: c.root }).content.product.version).toBe("v2.0.0");
    c.edit("content/site.yml", "  version: v2.0.0\n", "");
    c.edit("content/site.yml", /\n  announcement:\n.*\n.*\n/, "\n");
    expect(loadSite({ root: c.root }).content.product.version).toBeUndefined();
  });
});

describe("loadSite optional parts", () => {
  it("drops sections whose files are missing", async () => {
    const c = contentCopy();
    const { rmSync } = await import("node:fs");
    for (const s of ["how-it-works", "architecture", "features", "quick-start", "faq"]) rmSync(`${c.root}/content/sections/${s}.md`);
    c.edit("content/site.yml", /\nagent:\n(?: {2}.*\n|\n)*?(?=\S)/, "\n");
    c.edit("content/site.yml", SCREENSHOT_BLOCK, "\n");
    const { content } = loadSite({ root: c.root });
    expect(content.howItWorks).toBeUndefined();
    expect(content.architecture).toBeUndefined();
    expect(content.features).toBeUndefined();
    expect(content.quickStart).toBeUndefined();
    expect(content.faq).toBeUndefined();
    expect(content.agent).toBeUndefined();
    expect(content.screenshot).toBeUndefined();
    expect(content.usedOn).toBeUndefined();
  });

  it("reads a quick start without setup paths, and then needs no agent", () => {
    const c = contentCopy();
    c.edit("content/sections/quick-start.md", /\npaths:\n(?: {2}.*\n)+/, "\n");
    c.edit("content/site.yml", /\nagent:\n(?: {2}.*\n|\n)*?(?=\S)/, "\n");
    const { quickStart } = loadSite({ root: c.root }).content;
    expect(quickStart).toBeDefined();
    expect(quickStart).not.toHaveProperty("paths");
  });

  it("reads a workflow line, with its placeholders filled", () => {
    const c = contentCopy();
    c.edit("content/site.yml", "hero:\n", 'hero:\n  workflowLine: "uses: a/b@{{version}}"\n');
    const { hero } = loadSite({ root: c.root }).content;
    expect(hero.workflowLine).toBe("uses: a/b@v1.2.3");
    expect(hero.installCommand).toBeUndefined();
  });

  it("accepts a used-on title, site logos, a product logo and an svg image", () => {
    const c = contentCopy();
    c.write("content/images/logo.svg", '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 24"/>');
    c.edit("content/site.yml", "\nfooter:", "\nusedOn:\n  title: Runs on\n  sites:\n    - name: Example\n      href: https://example.com/\n      logo: { src: images/logo.svg, alt: Logo }\n\nfooter:");
    c.edit("content/site.yml", "  repoUrl:", "  logo: { src: images/logo.svg, alt: Slingshot }\n  repoUrl:");
    const { content } = loadSite({ root: c.root });
    expect(content.usedOn?.title).toBe("Runs on");
    expect(content.usedOn?.sites[0]?.logo).toMatchObject({ width: 120, height: 24 });
    expect(content.product.logo?.alt).toBe("Slingshot");
  });
});

describe("loadSite rejects bad content with a clear message", () => {
  const cases: Array<[string, (c: ReturnType<typeof contentCopy>) => void, RegExp]> = [
    ["a missing site.yml", (c) => c.write("content/site.yml", ""), /content\/site.yml: must be a mapping/],
    ["invalid YAML", (c) => c.write("content/site.yml", "url: [unclosed"), /not valid YAML/],
    ["an unknown top-level key", (c) => c.edit("content/site.yml", "language: en-US", "language: en-US\ncolour: red"), /has unknown key: colour/],
    ["a url without a trailing slash", (c) => c.edit("content/site.yml", "url: https://slingshot.andrewconnell.com/", "url: https://slingshot.andrewconnell.com"), /url must end with \//],
    ["an http url", (c) => c.edit("content/site.yml", "repoUrl: https://", "repoUrl: http://"), /product.repoUrl "http:.*" must be an https URL/],
    ["an empty title", (c) => c.edit("content/site.yml", /^title: .*$/m, 'title: ""'), /title must be a non-empty string/],
    ["an unknown placeholder", (c) => c.edit("content/site.yml", "{{version}} is out", "{{release}} is out"), /unknown or unset placeholder \{\{release\}\}/],
    ["an unknown icon", (c) => c.edit("content/site.yml", "icon: bot", "icon: robot"), /hero.actions\[1\].icon "robot" is not an icon/],
    ["no hero actions", (c) => c.edit("content/site.yml", /  actions:\n(?: {4}.*\n)+/, "  actions: []\n"), /hero.actions must have at least 1 item/],
    ["a bad action href", (c) => c.edit("content/site.yml", 'href: "{{repo}}/blob/main/docs/setup.md"', "href: javascript:alert(1)"), /must be an https URL, a #fragment or a site path/],
    ["a missing image", (c) => { addScreenshot(c); c.edit("content/site.yml", "images/shot-dark.svg", "images/nope.png"); }, /screenshot.image.srcDark images\/nope.png not found/],
    ["light and dark images of different sizes", (c) => { addScreenshot(c); c.edit("content/site.yml", "srcDark: images/shot-dark.svg", "srcDark: social.png"); }, /they must match/],
    ["an image that is not png or svg", (c) => { addScreenshot(c); c.write("content/images/x.gif", "GIF89a"); c.edit("content/site.yml", "images/shot-dark.svg", "images/x.gif"); }, /images must be .png or .svg/],
    ["a bad content signal", (c) => c.edit("content/site.yml", 'contentSignal: "search=yes, ai-input=yes, ai-train=no"', 'contentSignal: "train please"'), /contentSignal "train please" must look like/],
    ["a bad twitter handle", (c) => c.edit("content/site.yml", '"@andrewconnell_"', "andrewconnell_"), /author.twitter "andrewconnell_" must be an @handle/],
    ["both version and versionFrom", (c) => c.edit("content/site.yml", "versionFrom: ../package.json", "versionFrom: ../package.json\n  version: v1.0.0"), /set version or versionFrom, not both/],
    ["both an install command and a workflow line", (c) => c.edit("content/site.yml", "hero:\n", 'hero:\n  installCommand: npx tool\n  workflowLine: "uses: a/b@v1"\n'), /hero set installCommand or workflowLine, not both/],
    ["a versionFrom file that is missing", (c) => c.edit("content/site.yml", "versionFrom: ../package.json", "versionFrom: ../nope.json"), /versionFrom: ..\/nope.json does not exist/],
    ["a non-list keyword field", (c) => c.edit("content/site.yml", /^keywords: .*$/m, "keywords: dns"), /keywords must be a list/],
    ["an empty keyword", (c) => c.edit("content/site.yml", /^keywords: .*$/m, 'keywords: [""]'), /keywords\[0\] must be a non-empty string/],
    ["an empty footer link", (c) => c.edit("content/site.yml", '    - "[Setup guide]({{repo}}/blob/main/docs/setup.md)"', '    - ""'), /footer.links\[1\] must be a non-empty string/],
    ["a missing llms.txt", (c) => c.write("content/llms.txt", "no title here"), /content\/llms.txt: must start with a "# " title/],
    ["a section with an unknown front matter key", (c) => c.edit("content/sections/features.md", "navLabel: Features", "navLabel: Features\nsubtitle: x"), /features.md: front matter has unknown key: subtitle/],
    ["a feature with an unknown icon", (c) => c.edit("content/sections/features.md", "{icon=layers}", "{icon=cake}"), /"cake" is not an icon/],
    ["a feature with an unknown attribute", (c) => c.edit("content/sections/features.md", "{icon=layers}", "{icon=layers color=red}"), /has unknown attributes: color/],
    ["a how-it-works step with attributes", (c) => c.edit("content/sections/how-it-works.md", "## It redirects\n", "## It redirects {icon=radar}\n"), /takes no \{…\} attributes/],
    ["setup paths without an agent", (c) => c.edit("content/site.yml", /\nagent:\n(?: {2}.*\n|\n)*?(?=\S)/, "\n"), /quick-start.md: paths needs the agent block in content\/site.yml/],
    ["setup paths with one heading", (c) => c.edit("content/sections/quick-start.md", "  manual: Do it yourself\n", ""), /quick-start.md: paths.manual must be a non-empty string/],
    ["setup paths with an unknown key", (c) => c.edit("content/sections/quick-start.md", "  manual:", "  other: x\n  manual:"), /quick-start.md: paths has unknown key: other/],
    ["an architecture section with a body", (c) => c.write("content/sections/architecture.md", `${c.read("content/sections/architecture.md")}\nSome prose.\n`), /architecture.md: must be front matter only/],
    ["an architecture section without a diagram", (c) => c.edit("content/sections/architecture.md", /diagram: .*\ndiagramAlt: .*\n/, ""), /architecture.md: diagram must be a non-empty string/],
    ["a quick start step numbered by hand", (c) => c.edit("content/sections/quick-start.md", /\n1\. Connect/, "\n5. Connect"), /number every list item "1\."/],
  ];

  for (const [name, breakIt, message] of cases) {
    it(`fails on ${name}`, () => {
      const c = contentCopy();
      breakIt(c);
      expect(() => loadSite({ root: c.root })).toThrow(message);
    });
  }

  it("fails on a question without a question mark", () => {
    const c = contentCopy();
    c.edit("content/sections/faq.md", /^(## .+)\?$/m, "$1");
    expect(() => loadSite({ root: c.root })).toThrow(/faq\.md.*must be a question/s);
  });

  it("throws ContentError, so the build prints a content message and not a stack", () => {
    const c = contentCopy();
    c.write("content/site.yml", "");
    expect(() => loadSite({ root: c.root })).toThrow(ContentError);
  });

  it("fails when site.yml does not exist", () => {
    expect(() => loadSite({ root: "/nonexistent" })).toThrow(/content\/site.yml: not found/);
  });

  it("fails when llms.txt does not exist", async () => {
    const c = contentCopy();
    const { rmSync } = await import("node:fs");
    rmSync(`${c.root}/content/llms.txt`);
    expect(() => loadSite({ root: c.root })).toThrow(/content\/llms.txt: not found/);
  });
});

describe("loadSite includes", () => {
  const guide = "../docs/setup.md";
  const fork = readIncludes(readFileSync(join(SITE_ROOT, guide), "utf8"), guide).get("fork")!;

  it("fills includes in llms.txt", () => {
    const { llms } = realSite();
    expect(llms).toContain(fork);
    expect(llms).not.toContain("{{>");
  });

  it("fails on an unknown include", () => {
    const c = contentCopy();
    c.write("content/llms.txt", `${c.read("content/llms.txt")}\n{{> nope}}\n`);
    expect(() => loadSite({ root: c.root })).toThrow(ContentError);
    expect(() => loadSite({ root: c.root })).toThrow(/^content\/llms.txt: block "nope"/);
  });

  it("fails on an unused block", () => {
    const c = contentCopy();
    c.edit("content/llms.txt", "{{> fork}}\n", "");
    expect(() => loadSite({ root: c.root })).toThrow(ContentError);
    expect(() => loadSite({ root: c.root })).toThrow(/block "fork": is never referenced/);
  });

  it("leaves included text alone", () => {
    const c = contentCopy();
    const literal = "Keep {{version}}, {{nope}}, {{> fork}} and $& as written.";
    c.write(guide, c.read(guide).replace("<!-- include:start fork -->\n", (marker) => `${marker}\`\`\`text\n${literal}\n\`\`\`\n`));
    expect(loadSite({ root: c.root }).llms).toContain(literal);
  });

  it("works without includesFrom", () => {
    const c = contentCopy();
    c.edit("content/site.yml", /^includesFrom: .*\n/m, "");
    c.write("content/llms.txt", "# Title\n\nNothing to include.\n");
    expect(loadSite({ root: c.root }).llms).toBe("# Title\n\nNothing to include.\n");
  });

  it("fails on a reference without includesFrom", () => {
    const c = contentCopy();
    c.edit("content/site.yml", /^includesFrom: .*\n/m, "");
    expect(() => loadSite({ root: c.root })).toThrow(ContentError);
    expect(() => loadSite({ root: c.root })).toThrow(/content\/llms.txt: block "prerequisites": is not defined/);
  });

  it("fails on an includesFrom file that is missing", () => {
    const c = contentCopy();
    rmSync(join(c.root, guide));
    expect(() => loadSite({ root: c.root })).toThrow(ContentError);
    expect(() => loadSite({ root: c.root })).toThrow("content/site.yml: includesFrom: ../docs/setup.md does not exist");
  });

  it("reports a broken marker in the included file as a content error", () => {
    const c = contentCopy();
    c.edit(guide, "<!-- include:end fork -->", "");
    expect(() => loadSite({ root: c.root })).toThrow(ContentError);
    expect(() => loadSite({ root: c.root })).toThrow(/^..\/docs\/setup.md: block /);
  });

  it("names the included file, so the dev server can watch it", () => {
    expect(realSite().includesFile).toBe(join(SITE_ROOT, guide));
  });
});

describe("fillPlaceholders", () => {
  it("fills known names, allowing spaces, and leaves single braces alone", () => {
    expect(fillPlaceholders("{{ a }}/{{a}} repos/{owner}", { a: "x" }, "f")).toBe("x/x repos/{owner}");
  });

  it("rejects an unset value", () => {
    expect(() => fillPlaceholders("{{npm}}", { npm: undefined }, "f")).toThrow(/f: unknown or unset placeholder \{\{npm\}\}/);
  });
});
