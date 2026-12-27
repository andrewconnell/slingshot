// Slingshot-specific: the site's claims checked against the repository it
// ships from. A project that copies site/ replaces this file with its own.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { render } from "../src/entry-server";
import { imageFile, loadSite } from "../src/content/load.ts";
import { renderHead } from "../src/generate/head.ts";
import { renderMarkdown } from "../src/generate/markdown.ts";
import { EXAMPLE_STATS } from "../tools/screenshot.mts";
import { SITE_ROOT } from "./helpers.ts";

const REPO_ROOT = join(SITE_ROOT, "..");
const repoFile = (path: string) => readFileSync(join(REPO_ROOT, path), "utf8");

// analytics off: its footer note links docs/site.md
const site = loadSite({ root: SITE_ROOT });
const { content, meta, llms } = site;
const page = renderMarkdown(site);
const html = render(content);
/** What a reader or an agent gets, by the name a failure shows. */
const outputs = { "index.html": renderHead(site) + html, "index.md": page, "llms.txt": llms };

/** Splits Markdown into its prose and the lines inside its code fences. */
function splitFences(markdown: string): { prose: string; code: string[] } {
  const prose: string[] = [];
  const code: string[] = [];
  let fence: string | undefined;
  for (const line of markdown.split("\n")) {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (mark?.startsWith(fence) && line.trim() === mark) fence = undefined;
      else code.push(line.trim());
    } else if (mark) fence = mark;
    else prose.push(line);
  }
  return { prose: prose.join("\n"), code };
}

const codeSpans = (prose: string): string[] => [...prose.matchAll(/(?<!`)`([^`\n]+)`(?!`)/g)].map((m) => m[1]);

/**
 * The ids GitHub gives a document's headings: the text without its
 * markup, in lowercase, with only letters, digits, `_`, `-` and spaces
 * kept, and each space as a dash. A repeated id gets -1, -2 and so on.
 */
function headingIds(markdown: string): Set<string> {
  const ids = new Set<string>();
  for (const [, heading] of splitFences(markdown).prose.matchAll(/^ {0,3}#{1,6}[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/gm)) {
    const base = heading
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/<[^>]+>/g, "")
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, "")
      .replace(/ /g, "-");
    let id = base;
    for (let n = 1; ids.has(id); n++) id = `${base}-${n}`;
    ids.add(id);
  }
  return ids;
}

/** The first code span of each row of the tables under a heading. */
function tableNames(path: string, heading: string): string[] {
  const body = repoFile(path).split(`\n${heading}\n`)[1]?.split(/\n#{1,6} /)[0];
  if (body === undefined) throw new Error(`${path} has no "${heading}" heading`);
  return [...body.matchAll(/^\| `([^`]+)`/gm)].map((m) => m[1]);
}

describe("the site agrees with the repository", () => {
  it("links resolve", () => {
    const files = new Set(execFileSync("git", ["ls-files", "-z"], { cwd: REPO_ROOT, encoding: "utf8" }).split("\0"));
    const pageIds = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));

    /** Why a link does not resolve, or undefined. Other sites are not checked. */
    const problem = (href: string): string | undefined => {
      const [address, fragment] = href.split("#");
      if (address.startsWith(meta.url)) {
        const path = address.slice(meta.url.length);
        const generated = ["", "index.md", "llms.txt"];
        if (!generated.includes(path) && !existsSync(imageFile(SITE_ROOT, path))) return "no such file on the site";
        return fragment === undefined || (path === "" && pageIds.has(fragment)) ? undefined : "no such id on the page";
      }
      if (address === content.product.repoUrl) return undefined;
      if (!address.startsWith(`${content.product.repoUrl}/`)) return undefined;
      const path = address.slice(`${content.product.repoUrl}/blob/main/`.length);
      if (!address.startsWith(`${content.product.repoUrl}/blob/main/`)) return "not a blob/main link";
      if (!files.has(path)) return "no such file in the repo";
      return fragment === undefined || headingIds(repoFile(path)).has(fragment) ? undefined : "no such heading";
    };

    let checked = 0;
    const broken: string[] = [];
    for (const [name, text] of Object.entries({ "index.md": page, "llms.txt": llms })) {
      for (const [, href] of text.matchAll(/\]\(<?([^)\s>]+)/g)) {
        const why = problem(href);
        if (why) broken.push(`${name}: ${href}: ${why}`);
        checked++;
      }
    }
    // the page's own links: the header's are in no Markdown output
    for (const [, href] of html.matchAll(/<a\b[^>]*\shref="([^"]+)"/g)) {
      const why = problem(new URL(href, meta.url).href);
      if (why) broken.push(`index.html: ${href}: ${why}`);
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
    expect(broken).toEqual([]);
  });

  it("reads heading ids the way GitHub writes them", () => {
    const ids = headingIds("# Set up `gh`: A & B\n## Same\n### Same\n```shell\n# not one\n```\n## [Link](x.md) under_score ##\n## Same-1\n");
    expect([...ids]).toEqual(["set-up-gh-a--b", "same", "same-1", "link-under_score", "same-1-1"]);
  });

  it("names real tools and commands", () => {
    const tools = tableNames("packages/admin/README.md", "### Tools");
    // `domain attach <host> [--dry-run]` is the command "domain attach"
    const commands = tableNames("packages/cli/README.md", "## Commands").map((usage) => usage.split(/ (?=[[<-])/)[0]);
    expect(tools).toContain("create_link");
    expect(commands).toContain("domain attach");
    // a column `wrangler d1 list` prints
    const notTools = ["created_at"];

    const unknown: string[] = [];
    const found = { tools: 0, commands: 0 };
    for (const [name, text] of Object.entries({ "index.md": page, "llms.txt": llms })) {
      const { prose, code } = splitFences(text);
      const spans = codeSpans(prose);
      for (const span of spans) {
        if (!/^[a-z0-9]+(_[a-z0-9]+)+$/.test(span) || notTools.includes(span)) continue;
        found.tools++;
        if (!tools.includes(span)) unknown.push(`${name}: ${span}`);
      }
      for (const line of [...spans, ...code]) {
        for (const [, used] of line.matchAll(/(?:^|[;&|]\s*)slingshot\s+([^;&|]+)/g)) {
          found.commands++;
          if (!commands.some((command) => `${used.trim()} `.startsWith(`${command} `))) unknown.push(`${name}: slingshot ${used}`);
        }
      }
    }
    expect(found.tools).toBeGreaterThan(0);
    expect(found.commands).toBeGreaterThan(0);
    expect(unknown).toEqual([]);
  });

  it("shows no operator's values", () => {
    const allowed = [
      /^(.+\.)?example\.com$/,
      // the site and its author
      /^slingshot\.andrewconnell\.com$/,
      /^(www\.)?andrewconnell\.com$/,
      // the public sites it links to or names
      /^(cli\.)?github\.com$/,
      /^(dash|developers)\.cloudflare\.com$/,
      /^entra\.microsoft\.com$/,
      /^www\.npmjs\.com$/,
      /^short\.io$/,
      // the JSON-LD vocabulary
      /^schema\.org$/,
    ];
    // dotted names that are not hostnames; .md is also a country's domain
    const names = /^([\w-]+\.(csv|js|json|png|svg|toml|ts|txt|yml)|(CHANGELOG|README|SECURITY|index|quick-start|setup|site)\.md|http\.host|http\.request\.uri\.path|paths\.agent|product\.(repoUrl|versionFrom)|software\.(npmUrl|marketplaceUrl))$/;
    const dir = (path: string) => readdirSync(join(SITE_ROOT, path)).map((file) => `${path}/${file}`);
    const texts: Record<string, string> = { ...outputs, "the screenshot's data": JSON.stringify(EXAMPLE_STATS) };
    for (const file of ["content/site.yml", ...dir("content/sections"), ...dir("content/diagrams")]) {
      texts[file] = readFileSync(join(SITE_ROOT, file), "utf8");
    }
    const found: string[] = [];
    for (const [name, text] of Object.entries(texts)) {
      for (const [host] of text.matchAll(/(?<![\w.-])(?:[\w-]+\.)+[a-z]{2,}(?![\w-])/gi)) {
        if (!names.test(host) && !allowed.some((ok) => ok.test(host))) found.push(`${name}: ${host}`);
      }
      // account and namespace ids, database ids and allow-list entries
      for (const [id] of text.matchAll(/\b[0-9a-f]{32}\b|\b(?!0{8}-)[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b|\bgithub:\d+/gi)) found.push(`${name}: ${id}`);
    }
    expect([...new Set(found)]).toEqual([]);
  });

  it("is not called pre-release", () => {
    for (const [name, text] of Object.entries(outputs)) expect(text, name).not.toMatch(/pre-?\s?release/i);
  });

  it("matches the license and version", () => {
    const pkg = JSON.parse(repoFile("package.json")) as { version: string; license: string };
    expect(content.product.version).toBe(`v${pkg.version}`);
    expect(content.footer.license).toBe(pkg.license);
    expect(meta.software.license.label).toBe(pkg.license);
  });
});

describe("the stats screenshot", () => {
  it("shows example data that adds up", () => {
    const { from, to, totals, daily, breakdowns } = EXAMPLE_STATS;
    const sum = (rows: ReadonlyArray<{ clicks: number }>) => rows.reduce((total, row) => total + row.clicks, 0);
    expect(daily).toHaveLength(30);
    expect([daily[0]?.date, daily.at(-1)?.date]).toEqual([from, to]);
    expect(daily.reduce((total, day) => total + day.edge, 0)).toBe(totals.clicks);
    for (const [dimension, rows] of Object.entries(breakdowns)) expect(sum(rows), dimension).toBe(totals.clicks);
  });

  it("is described by its alt text, and its caption calls it an example", () => {
    const { image, caption } = content.screenshot!;
    expect(image.srcDark).toBeDefined();
    expect(image.alt).toContain(EXAMPLE_STATS.subject.shortUrl);
    expect(image.alt).toContain(`${EXAMPLE_STATS.totals.clicks} clicks`);
    expect(caption).toMatch(/\bexample\b/);
  });
});
