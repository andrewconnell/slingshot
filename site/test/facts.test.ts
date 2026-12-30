// Slingshot-specific: the site's claims checked against the repository it
// ships from. A project that copies site/ replaces this file with its own.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { describe, expect, it } from "vitest";
import { render } from "../src/entry-server";
import { imageFile, loadSite } from "../src/content/load.ts";
import { renderHead } from "../src/generate/head.ts";
import { renderMarkdown } from "../src/generate/markdown.ts";
import { EXAMPLE_STATS } from "../tools/screenshot.mts";
import { SITE_ROOT } from "./helpers.ts";

const REPO_ROOT = join(SITE_ROOT, "..");
const repoFile = (path: string) => readFileSync(join(REPO_ROOT, path), "utf8");

// analytics off, as in every build but the Pages deploy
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

/** The code spans in the first cell of each table row under a heading. */
function tableNames(path: string, heading: string): string[] {
  const body = repoFile(path).split(`\n${heading}\n`)[1]?.split(/\n#{1,6} /)[0];
  if (body === undefined) throw new Error(`${path} has no "${heading}" heading`);
  return [...body.matchAll(/^\| (`(?:\\\||[^|])+)/gm)].flatMap((m) => codeSpans(m[1]));
}

/** Every file git tracks, relative to the repo's root. */
const tracked = new Set(execFileSync("git", ["ls-files", "-z"], { cwd: REPO_ROOT, encoding: "utf8" }).split("\0"));
const trackedNames = new Set([...tracked].map((path) => basename(path)));

const REPO_URL = content.product.repoUrl;
/** Pages of the repo that are not files. */
const REPO_PAGES = ["", "/issues", "/releases"];
const pageIds = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));

/** Why a link does not resolve, or undefined. Other sites are not checked. */
function linkProblem(href: string): string | undefined {
  if (!href.startsWith("https://")) return "not an https address";
  const [address, fragment] = href.split("#");
  if (address.startsWith(meta.url)) {
    const path = address.slice(meta.url.length);
    if (!["", "index.md", "llms.txt"].includes(path) && !existsSync(imageFile(SITE_ROOT, path))) return "no such file on the site";
    return fragment === undefined || (path === "" && pageIds.has(fragment)) ? undefined : "no such id on the page";
  }
  if (!/^https:\/\/(www\.)?github\.com\/andrewconnell(\/|$)/i.test(address)) return undefined;
  if (address !== REPO_URL && !address.startsWith(`${REPO_URL}/`)) return "wrong repo";
  const rest = address.slice(REPO_URL.length);
  if (REPO_PAGES.includes(rest)) return undefined;
  if (!rest.startsWith("/blob/main/")) return "not a blob/main link or a known page";
  const path = rest.slice("/blob/main/".length);
  if (!tracked.has(path)) return "no such file in the repo";
  return fragment === undefined || headingIds(repoFile(path)).has(fragment) ? undefined : "no such heading";
}

/** A Markdown text's links, and the author's GitHub addresses outside links. */
function linksIn(markdown: string): string[] {
  const links = [...markdown.matchAll(/\]\(\s*<?([^)\s>]+)|^\s*\[[^\]^][^\]]*\]:\s*<?([^\s>]+)/gm)].map((m) => m[1] ?? m[2]);
  const bare = [...markdown.matchAll(/(?:https?:\/\/)?(?:www\.)?github\.com\/andrewconnell(?![\w-])[^\s()<>`"']*/gi)];
  return [...links, ...bare.map(([address]) => address.replace(/[.,:;]+$/, "").replace(/^(?!https?:)/i, "https://"))];
}

const brokenLinks = (links: string[]): string[] =>
  links.flatMap((href) => {
    const why = linkProblem(href);
    return why ? [`${href}: ${why}`] : [];
  });

const TOOLS = tableNames("packages/admin/README.md", "### Tools");
// `domain attach <host> [--dry-run]` is the command "domain attach"
const COMMANDS = [...tableNames("packages/cli/README.md", "## Commands").map((usage) => usage.split(/ (?=[[<-])/)[0]), "--help", "-h"];

/** The MCP tools and `slingshot` commands a text names. */
function namesIn(markdown: string): { tools: string[]; commands: string[] } {
  const { prose, code } = splitFences(markdown);
  const spans = codeSpans(prose);
  // fields that `cf d1 list` and `cf workers versions list` print
  const snake = spans.filter((span) => /^[a-z0-9]+(_[a-z0-9]+)+$/.test(span) && !["created_at", "created_on"].includes(span));
  // a name of one word is a tool only where the text says so
  const called = [...prose.matchAll(/`([a-z0-9]+)` (?:MCP )?tools?\b|\btools? `([a-z0-9]+)`/g)].map((m) => m[1] ?? m[2]);
  const run = /(?:^|[;&|]\s*)(?:\$\s+)?(?:\w+=\S*\s+)*(?:npx\s+(?:-\S+\s+)*)?(?:slingshot|@andrewconnell\/slingshot-cli(?:@\S+)?)\s+([^;&|]+)/g;
  const commands = [...spans, ...code].flatMap((line) => [...line.matchAll(run)].map((m) => m[1].trim()));
  return { tools: [...snake, ...called], commands };
}

function unknownNames(markdown: string): string[] {
  const { tools, commands } = namesIn(markdown);
  return [
    ...tools.filter((tool) => !TOOLS.includes(tool)),
    ...commands.filter((used) => !COMMANDS.some((command) => `${used} `.startsWith(`${command} `))).map((used) => `slingshot ${used}`),
  ];
}

const ALLOWED_HOSTS = [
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
const NOT_HOSTS = [
  // written by the site's build, or by a command in the runbook
  "index.html", "index.md", "robots.txt", "sitemap.xml", "links.csv",
  "Node.js",
  // fields of a Cloudflare rule and keys of site.yml
  "http.host", "http.request.uri.path",
  "paths.agent", "product.repoUrl", "product.versionFrom", "software.npmUrl", "software.marketplaceUrl",
];

/** Hostnames that are not allowed, and real-looking ids. */
function operatorValues(text: string): string[] {
  const hosts = [...text.matchAll(/(?<![\w.-])(?:[\w-]+\.)+[a-z]{2,}(?![\w-])/gi)].filter(({ 0: name, index }) => {
    if (ALLOWED_HOSTS.some((ok) => ok.test(name))) return false;
    // `.md` is a country's domain too: after // or @ it is never a file
    const address = /(\/\/|@)$/.test(text.slice(0, index));
    return address || !(NOT_HOSTS.includes(name) || trackedNames.has(name));
  });
  // account and namespace ids, database ids and allow-list entries
  const ids = text.matchAll(/\b[0-9a-f]{32}\b|\b(?!0{8}-)[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b|\bgithub:\d+/gi);
  return [...hosts, ...ids].map((m) => m[0]);
}

describe("the site agrees with the repository", () => {
  it("links resolve", () => {
    // the page's own links too: the header's are in no Markdown output
    const own = [...html.matchAll(/<a\b[^>]*\shref="([^"]+)"/g)].map((m) => new URL(m[1], meta.url).href);
    for (const [name, links] of Object.entries({ "index.html": own, "index.md": linksIn(page), "llms.txt": linksIn(llms) })) {
      expect(links.length, name).toBeGreaterThan(0);
      expect(brokenLinks(links), name).toEqual([]);
    }
  });

  it("the analytics note links the privacy policy and the cookie preferences", () => {
    // only a build with analytics on shows the note
    const { analytics } = loadSite({ root: SITE_ROOT, analytics: { on: true, ids: { AHREFS_ANALYTICS_ID: "test-ahrefs-key" } } }).content;
    const links = linksIn(analytics?.privacyNote ?? "");
    // the consent script opens its preferences only for exactly the second address
    expect(links).toEqual(["https://www.andrewconnell.com/pages/privacy-policy/", "https://www.andrewconnell.com/#cookie-preferences"]);
    expect(brokenLinks(links)).toEqual([]);
  });

  it("tells a broken link from a good one", () => {
    const good = `[a](${REPO_URL}) [b](${REPO_URL}/issues) ${REPO_URL}/releases. [c](${REPO_URL}/blob/main/docs/setup.md#deploy) [d](${meta.url}#features) [e](https://www.example.com/)
\`gh repo fork andrewconnell/slingshot --clone\` \`https://github.com/<owner>/slingshot/actions\``;
    expect(brokenLinks(linksIn(good))).toEqual([]);
    const bad = ["docs/setup.md", "#deploy", "http://www.example.com/", "https://github.com/andrewconnell/slingshots", "https://github.com/andrewconnell", `${REPO_URL}/wiki`, `${REPO_URL}/blob/main/docs/Setup.md`, `${REPO_URL}/blob/main/docs/setup.md#nope`, `${meta.url}nope.md`];
    for (const href of bad) expect(brokenLinks(linksIn(`See [x](${href}).`)), href).not.toEqual([]);
    for (const text of ["Open github.com/andrewconnell/other.", "`git clone https://github.com/andrewconnell/other`", "[x]: docs/setup.md"]) expect(brokenLinks(linksIn(text)), text).toHaveLength(1);
  });

  it("reads heading ids the way GitHub writes them", () => {
    const ids = headingIds("# Set up `gh`: A & B\n## Same\n### Same\n```shell\n# not one\n```\n## [Link](x.md) under_score ##\n## Same-1\n");
    expect([...ids]).toEqual(["set-up-gh-a--b", "same", "same-1", "link-under_score", "same-1-1"]);
  });

  it("names real tools and commands", () => {
    expect(TOOLS).toContain("create_link");
    expect(COMMANDS).toEqual(expect.arrayContaining(["domain attach", "--version"]));
    const all = `${page}\n${llms}`;
    expect(namesIn(all).tools).toEqual(expect.arrayContaining(["get_stats", "whoami"]));
    expect(namesIn(all).commands.length).toBeGreaterThan(0);
    expect({ page: unknownNames(page), llms: unknownNames(llms) }).toEqual({ page: [], llms: [] });
  });

  it("tells a made-up name from a real one", () => {
    const good = "Call the `whoami` tool, not the `whoami` command of `wrangler`. `slingshot --version`, `slingshot --help`\n```shell\n$ slingshot login --api-url x\nnpx -y slingshot csv export --out l.csv\n```";
    expect(unknownNames(good)).toEqual([]);
    for (const text of ["`show_stats`", "the `whois` tool", "the MCP tool `whois`", "`slingshot --nope`", "`npx slingshot attach x`", "`$ slingshot attach x`", "`npx @andrewconnell/slingshot-cli attach x`", "`cd x && slingshot domains`"]) {
      expect(unknownNames(text), text).toHaveLength(1);
    }
  });

  it("shows no operator's values", () => {
    const dir = (path: string) => readdirSync(join(SITE_ROOT, path)).map((file) => `${path}/${file}`);
    const texts: Record<string, string> = { ...outputs, "the screenshot's data": JSON.stringify(EXAMPLE_STATS) };
    for (const file of ["content/site.yml", ...dir("content/sections"), ...dir("content/diagrams")]) {
      texts[file] = readFileSync(join(SITE_ROOT, file), "utf8");
    }
    for (const [name, text] of Object.entries(texts)) expect(operatorValues(text), name).toEqual([]);
  });

  it("tells a hostname from a file name", () => {
    expect(operatorValues("See `docs/setup.md`, vite.config.mts, src/App.tsx, .github/dependabot.yml and CLAUDE.md on go.example.com.")).toEqual([]);
    for (const text of ["acme.dev", "go.acme.md", "acme.md", "docs/nope.md", "https://setup.md/x", "me@setup.md", "nope.yaml", "0123456789abcdef0123456789abcdef", "github:1234"]) {
      expect(operatorValues(text), text).toHaveLength(1);
    }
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
