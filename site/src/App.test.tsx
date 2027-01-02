import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { App, buildNav } from "./App";
import type { SiteContent } from "./content/types";
import { fullContent, realSite } from "../test/helpers";

const real = realSite().content;
const full = fullContent(real);

/** The template's layout: no architecture section and no setup paths. */
const plain: SiteContent = { ...real, architecture: undefined, quickStart: { ...real.quickStart!, paths: undefined } };

/** The setup section's markup. */
const setup = (content: SiteContent) =>
  renderToStaticMarkup(<App content={content} />).match(/<section id="quick-start"[\s\S]*?<\/section>/)?.[0] ?? "";

const minimal: SiteContent = {
  product: { name: "Tool", tagline: "Does a thing", description: "It does a thing.", repoUrl: "https://github.com/x/tool" },
  hero: { actions: [{ label: "Get started", href: "#quick-start" }] },
  footer: { links: [], author: { label: "Andrew Connell", href: "https://www.andrewconnell.com" }, license: "MIT" },
};

describe("App", () => {
  it("renders every section the content has, and no used-on list or Marketplace link", () => {
    const html = renderToStaticMarkup(<App content={real} />);
    for (const id of ["how-it-works", "architecture", "features", "quick-start", "faq"]) expect(html).toContain(`id="${id}"`);
    expect(html).not.toContain('id="used-on-title"');
    expect(html).not.toContain("/marketplace/");
    expect(html).toContain('id="agent-runbook-title"');
    expect(html).toContain('href="llms.txt"');
  });

  it("offers the agent prompt alone in the hero chip, with no tabs", () => {
    const hero = renderToStaticMarkup(<App content={real} />).match(/<section aria-labelledby="hero-title"[\s\S]*?<\/section>/)?.[0] ?? "";
    expect(hero).toContain("https://slingshot.andrewconnell.com/llms.txt");
    expect(hero).toContain('aria-label="Copy agent prompt"');
    expect(hero).not.toContain('role="tablist"');
    expect(hero).not.toMatch(/Copy (install command|workflow line)/);
  });

  it("renders the optional parts: a workflow line tab and a used-on list", () => {
    const html = renderToStaticMarkup(<App content={full} />);
    expect(html).toContain('id="used-on-title"');
    expect(html).toContain('role="tablist"');
    expect(html).toContain("uses: a/b@v9.9.9");
    expect(html).toContain("How it works, briefly.");
    expect(html).toContain("What you get.");
  });

  it("ends the page with the questions, after the used-on list", () => {
    const html = renderToStaticMarkup(<App content={{ ...real, usedOn: { sites: [{ name: "example.com", href: "https://example.com" }] } }} />);
    const sections = [...html.matchAll(/<section[^>]*aria-labelledby="([^"]+)"/g)].map((m) => m[1]);
    expect(sections.slice(-2)).toEqual(["used-on-title", "faq-title"]);
  });

  it("renders only the hero, header and footer for minimal content", () => {
    const html = renderToStaticMarkup(<App content={minimal} />);
    expect(html).toContain("Does a thing");
    for (const id of ["how-it-works", "architecture", "features", "quick-start", "used-on-title", "faq"]) expect(html).not.toContain(`id="${id}"`);
    expect(html).not.toContain("Copy workflow line");
    expect(html).not.toContain('role="tablist"');
    expect(html).not.toContain("agent-runbook-title");
  });

  it("builds header links only for sections that exist", () => {
    expect(buildNav(minimal)).toEqual([]);
    expect(buildNav(real).map((n) => n.href)).toEqual(["#how-it-works", "#architecture", "#features", "#quick-start", "https://github.com/sponsors/andrewconnell"]);
    expect(buildNav(plain).map((n) => n.href)).toEqual(["#how-it-works", "#features", "#quick-start", "https://github.com/sponsors/andrewconnell"]);
  });

  it("renders the sections in page order, with a header link to the architecture", () => {
    const html = renderToStaticMarkup(<App content={full} />);
    const marks = ['id="hero-title"', 'src="images/shot-light.png"', 'id="how-it-works"', 'id="architecture"', 'id="features"', 'id="quick-start"'];
    const at = marks.map((mark) => html.indexOf(mark));
    expect(at).not.toContain(-1);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(html).toContain('href="#architecture"');
  });

  it("shows the architecture diagram under a labelled heading", () => {
    const html = renderToStaticMarkup(<App content={real} />);
    const section = html.match(/<section id="architecture" aria-labelledby="architecture-title"[\s\S]*?<\/section>/)?.[0] ?? "";
    expect(section).toContain('<h2 id="architecture-title"');
    expect(section).toContain('src="images/diagram-architecture-light.svg"');
    expect(section).toContain('src="images/diagram-architecture-dark.svg"');
  });

  it("puts the agent path, with its prompt, before the manual steps", () => {
    const html = setup(real);
    const headings = [...html.matchAll(/<h([23])[^>]*>([^<]*)<\/h\1>/g)].map((m) => [m[1], m[2]]);
    expect(headings).toEqual([
      ["2", real.quickStart!.title],
      ["3", "Give it to your agent"],
      ["3", "Do it yourself"],
    ]);
    expect(html.split(real.agent!.prompt)).toHaveLength(2);
    expect(html.match(/aria-label="Copy agent prompt"/g)).toHaveLength(1);
    expect(html.indexOf(real.agent!.prompt)).toBeLessThan(html.indexOf("Do it yourself"));
    expect(html.indexOf("Do it yourself")).toBeLessThan(html.indexOf("<ol"));
  });

  it("keeps the agent card beside the steps without setup paths", () => {
    const html = setup(plain);
    expect(html).toContain("lg:sticky");
    expect([...html.matchAll(/<h3[^>]*>([^<]*)<\/h3>/g)].map((m) => m[1])).toEqual([real.agent!.title]);
    expect(html.indexOf('id="agent-runbook-title"')).toBeLessThan(html.indexOf("<ol"));
  });

  it("ends the header links with Support, in a new tab, only when a sponsor URL is set", () => {
    const sponsorUrl = "https://github.com/sponsors/x";
    const content = { ...minimal, product: { ...minimal.product, sponsorUrl } };
    expect(buildNav(content)).toEqual([{ label: "Support", href: sponsorUrl, external: true }]);
    const link = renderToStaticMarkup(<App content={content} />).match(/<a href="https:\/\/github\.com\/sponsors\/x"[^>]*>/)?.[0] ?? "";
    expect(link).toContain('target="_blank"');
    expect(link).toContain('rel="noopener noreferrer"');
    expect(renderToStaticMarkup(<App content={minimal} />)).not.toContain("Support");
  });

  it("renders inline Markdown as elements, never as raw HTML", () => {
    const html = renderToStaticMarkup(
      <App content={{ ...minimal, product: { ...minimal.product, description: "Use `x` and <b>no</b> **bold** [docs](https://d.example)" } }} />,
    );
    expect(html).toContain("<code");
    expect(html).toContain("&lt;b&gt;no&lt;/b&gt;");
    expect(html).toContain("<strong");
    expect(html).toContain('href="https://d.example"');
  });

  it("prerenders the theme toggle the same for both themes, with both icons in the HTML", () => {
    const html = renderToStaticMarkup(<App content={real} />);
    expect(html).toContain('aria-label="Switch to dark theme"');
    expect(html).toMatch(/class="size-5 dark:hidden"/);
    expect(html).toMatch(/class="hidden size-5 dark:block"/);
  });

  it("renders both screenshot variants with their sizes", () => {
    const html = renderToStaticMarkup(<App content={full} />);
    expect(html).toContain('src="images/shot-light.png"');
    expect(html).toContain('src="images/shot-dark.png"');
    expect(html).toContain('width="1600" height="900"');
    const classes = (src: string) => (html.match(new RegExp(`<img[^>]*src="${src}"[^>]*>`))?.[0] ?? "").match(/class="([^"]*)"/)?.[1] ?? "";
    expect(classes("images/shot-light.png")).toContain("dark:hidden");
    expect(classes("images/shot-light.png")).not.toContain("dark:block");
    expect(classes("images/shot-dark.png")).toContain("hidden dark:block");
  });

  it("breaks a tagline of several sentences only between them, and leaves one sentence alone", () => {
    const h1 = (html: string) => html.match(/<h1[\s\S]*?<\/h1>/)?.[0] ?? "";
    const several = h1(renderToStaticMarkup(<App content={{ ...minimal, product: { ...minimal.product, tagline: "Do this. Keep that." } }} />));
    expect(several).toContain('<span class="inline-block">Do this.</span> <span class="inline-block">Keep that.</span>');
    expect(h1(renderToStaticMarkup(<App content={minimal} />))).not.toContain("inline-block");
  });

  it("marks a link nofollow only when the content says so, and never shows the marker", () => {
    const text = "[A](https://a.example/){rel=nofollow} and [B](https://b.example/)";
    const html = renderToStaticMarkup(<App content={{ ...minimal, product: { ...minimal.product, description: text } }} />);
    expect(html).toMatch(/href="https:\/\/a\.example\/"[^>]*rel="nofollow noopener noreferrer"/);
    expect(html).toMatch(/href="https:\/\/b\.example\/"[^>]*rel="noopener noreferrer"/);
    expect(html).not.toContain("{rel=");
  });

  it("marks links that leave the site as external", () => {
    const html = renderToStaticMarkup(<App content={real} />);
    expect(html).toMatch(/href="https:\/\/github.com\/andrewconnell\/slingshot" target="_blank" rel="noopener noreferrer"/);
    expect(html).not.toMatch(/href="#quick-start"[^>]*target=/);
  });
});
