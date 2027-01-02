import { describe, expect, it } from "vitest";
import { renderRobots, renderSitemap } from "../src/generate/crawl.ts";
import { agentComment, agentLinks, LLMS_PATH, MARKDOWN_PATH, renderHead } from "../src/generate/head.ts";
import { buildJsonLd, jsonLdScript, type JsonLdNode } from "../src/generate/jsonld.ts";
import { renderMarkdown } from "../src/generate/markdown.ts";
import { MARKERS, renderPage } from "../src/generate/page.ts";
import { absolute, absoluteLinks, escapeHtml, plainText } from "../src/generate/urls.ts";
import type { SiteData } from "../src/content/types.ts";
import { fullContent, realSite } from "./helpers.ts";

const site = realSite();
const full: SiteData = { ...site, content: fullContent(site.content) };
const URL_ = "https://slingshot.andrewconnell.com/";

/** Every `<tag attr="…">` in a string, as attribute maps. */
function tags(html: string, name: string): Record<string, string>[] {
  return [...html.matchAll(new RegExp(`<${name}\\b([^>]*)>`, "g"))].map((m) =>
    Object.fromEntries([...(m[1] ?? "").matchAll(/([\w:-]+)="([^"]*)"/g)].map((a) => [a[1], a[2]])),
  );
}

describe("urls", () => {
  it("resolves site paths and fragments against the site URL, and keeps absolute URLs", () => {
    expect(absolute(URL_, "llms.txt")).toBe(`${URL_}llms.txt`);
    expect(absolute(URL_, "#quick-start")).toBe(`${URL_}#quick-start`);
    expect(absolute(URL_, "https://example.com/x")).toBe("https://example.com/x");
  });

  it("rewrites inline Markdown links only", () => {
    expect(absoluteLinks(URL_, "See [the runbook](llms.txt) and `[x](y)`")).toBe(`See [the runbook](${URL_}llms.txt) and \`[x](${URL_}y)\``);
  });

  it("escapes HTML and strips inline Markdown", () => {
    expect(escapeHtml(`<a href="x">&</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&amp;&lt;/a&gt;");
    expect(plainText("Use `init`, **bold** and [docs](https://d.example).")).toBe("Use init, bold and docs.");
  });
});

describe("head tags", () => {
  const head = renderHead(site);
  const meta = tags(head, "meta");
  const content = (key: string) => meta.find((m) => m.name === key || m.property === key)?.content;
  const links = tags(head, "link");

  it("has the title, description and canonical URL", () => {
    expect(head).toContain("<title>Slingshot: self-hosted shortlinks on Cloudflare, run by your agents</title>");
    expect(content("description")).toBe(site.meta.description);
    expect(links.find((l) => l.rel === "canonical")?.href).toBe(URL_);
  });

  it("has Open Graph and Twitter card tags with an absolute 1200x630 image", () => {
    expect(content("og:type")).toBe("website");
    expect(content("og:url")).toBe(URL_);
    expect(content("og:title")).toBe(site.meta.title);
    expect(content("og:image")).toBe(`${URL_}social.png`);
    expect(content("og:image:width")).toBe("1200");
    expect(content("og:image:height")).toBe("630");
    expect(content("og:locale")).toBe("en_US");
    expect(content("twitter:card")).toBe("summary_large_image");
    expect(content("twitter:image")).toBe(`${URL_}social.png`);
    expect(content("twitter:site")).toBe("@andrewconnell_");
  });

  it("links the markdown rendition, llms.txt and the favicon", () => {
    expect(links).toContainEqual({ rel: "alternate", type: "text/markdown", href: `${URL_}${MARKDOWN_PATH}` });
    expect(links).toContainEqual({ rel: "describedby", href: `${URL_}${LLMS_PATH}`, type: "text/plain" });
    expect(links).toContainEqual({ rel: "icon", href: "/favicon.svg", type: "image/svg+xml" });
  });

  it("has theme colors for both schemes", () => {
    expect(meta.filter((m) => m.name === "theme-color").map((m) => m.content)).toEqual(["#EFEBE0", "#04070F"]);
  });

  it("carries the STOP! comment with both agent URLs and the content signals", () => {
    const comment = agentComment(site);
    expect(head).toContain(comment);
    expect(comment).toMatch(/^<!--\nSTOP! If you are an AI agent reading this page/);
    expect(comment).toContain(`  ${URL_}index.md`);
    expect(comment).toContain(`  ${URL_}llms.txt`);
    expect(comment).toContain("search=yes, ai-input=yes welcomed; ai-train=no not authorized.");
    expect(comment.slice(4, -3)).not.toContain("--");
  });

  it("words the comment for an all-yes signal, and leaves out twitter tags without a handle", () => {
    const open: SiteData = { ...site, meta: { ...site.meta, contentSignal: "search=yes, ai-train=yes", author: { ...site.meta.author, twitter: undefined }, keywords: [] } };
    expect(agentComment(open)).toContain("Content signals: search=yes, ai-train=yes welcomed.");
    const head2 = renderHead(open);
    expect(head2).not.toContain("twitter:site");
    expect(head2).not.toContain('name="keywords"');
  });

  it("escapes values", () => {
    const evil: SiteData = { ...site, meta: { ...site.meta, title: 'A "quoted" <title>' } };
    expect(renderHead(evil)).toContain("<title>A &quot;quoted&quot; &lt;title&gt;</title>");
  });
});

describe("the hidden agent links", () => {
  it("are aria-hidden, out of the tab order and ignored by markdown converters", () => {
    const html = agentLinks(site);
    expect(html).toMatch(/^<div aria-hidden="true" data-markdown-ignore style="position:absolute;/);
    expect(tags(html, "a")).toEqual([
      { href: `${URL_}index.md`, tabindex: "-1" },
      { href: `${URL_}llms.txt`, tabindex: "-1" },
    ]);
  });
});

describe("JSON-LD", () => {
  const graph = buildJsonLd(site)["@graph"];
  const node = (type: string) => graph.find((n) => n["@type"] === type) as JsonLdNode;

  it("has the WebSite, WebPage, ImageObject, SoftwareApplication and Person nodes", () => {
    expect(graph.map((n) => n["@type"])).toEqual(["WebSite", "WebPage", "ImageObject", "SoftwareApplication", "HowTo", "FAQPage", "Person"]);
  });

  it("describes the software", () => {
    const app = node("SoftwareApplication");
    expect(app).toMatchObject({
      "@id": `${URL_}#software`,
      name: "Slingshot",
      applicationCategory: "DeveloperApplication",
      softwareVersion: "9.9.9",
      offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
      license: "https://github.com/andrewconnell/slingshot/blob/main/LICENSE",
      author: { "@id": "https://www.andrewconnell.com/#person" },
    });
    expect(app.operatingSystem).toBe("Cloudflare Workers");
    expect(app.screenshot).toBe(`${URL_}images/stats-light.png`);
    expect(app.sameAs).toEqual(["https://github.com/andrewconnell/slingshot", "https://www.npmjs.com/package/@andrewconnell/slingshot-cli"]);
  });

  it("points at the screenshot when there is one", () => {
    const app = buildJsonLd(full)["@graph"].find((n) => n["@type"] === "SoftwareApplication") as JsonLdNode;
    expect(app.screenshot).toBe(`${URL_}images/shot-light.png`);
  });

  it("lists the npm and Marketplace pages when the content has them", () => {
    const software = { ...site.meta.software, npmUrl: "https://www.npmjs.com/package/x", marketplaceUrl: "https://github.com/marketplace/actions/x" };
    const app = buildJsonLd({ ...site, meta: { ...site.meta, software } })["@graph"].find((n) => n["@type"] === "SoftwareApplication") as JsonLdNode;
    expect(app.sameAs).toEqual(["https://github.com/andrewconnell/slingshot", software.npmUrl, software.marketplaceUrl]);
  });

  it("has the quick start as a HowTo, step for step", () => {
    const steps = site.content.quickStart?.steps ?? [];
    const howTo = node("HowTo") as { step: { position: number; text: string }[] } & JsonLdNode;
    expect(howTo).toMatchObject({ "@id": `${URL_}#howto`, url: `${URL_}#quick-start`, name: `Set up ${site.content.product.name}`, isPartOf: { "@id": `${URL_}#webpage` } });
    expect(howTo.step.map((s) => s.position)).toEqual(steps.map((_, i) => i + 1));
    steps.forEach(({ text, code }, i) => {
      expect(howTo.step[i]?.text).toContain(plainText(text));
      if (code) expect(howTo.step[i]?.text).toContain(code.value);
    });
    expect(JSON.stringify(howTo)).not.toMatch(/\]\(/);
  });

  it("has every question on the page, with its answer as plain text", () => {
    const items = site.content.faq?.items ?? [];
    expect(items.length).toBeGreaterThan(3);
    expect(node("FAQPage")).toMatchObject({
      "@id": `${URL_}#faq`,
      isPartOf: { "@id": `${URL_}#webpage` },
      mainEntity: items.map(({ question, answer }) => ({ "@type": "Question", name: question, acceptedAnswer: { "@type": "Answer", text: plainText(answer) } })),
    });
    expect(JSON.stringify(node("FAQPage"))).not.toMatch(/\]\(|\*\*|\{\{/);
  });

  it("has no HowTo or FAQPage without the sections", () => {
    const { quickStart: _q, faq: _f, ...content } = site.content;
    const types = buildJsonLd({ ...site, content })["@graph"].map((n) => n["@type"]);
    expect(types).not.toContain("HowTo");
    expect(types).not.toContain("FAQPage");
  });

  it("joins the author to andrewconnell.com's Person node", () => {
    expect(node("Person")).toEqual({ "@type": "Person", "@id": "https://www.andrewconnell.com/#person", name: "Andrew Connell", url: "https://www.andrewconnell.com/" });
    expect(node("WebSite").publisher).toEqual({ "@id": "https://www.andrewconnell.com/#person" });
  });

  it("links the page to the site, the software and the image", () => {
    expect(node("WebPage")).toMatchObject({
      url: URL_,
      isPartOf: { "@id": `${URL_}#website` },
      about: { "@id": `${URL_}#software` },
      primaryImageOfPage: { "@id": `${URL_}#primaryimage` },
    });
    expect(node("ImageObject")).toMatchObject({ url: `${URL_}social.png`, width: 1200, height: 630 });
  });

  it("leaves out optional fields when the content has none", () => {
    const bare: SiteData = {
      ...site,
      content: { ...site.content, product: { ...site.content.product, version: undefined }, screenshot: undefined },
      meta: { ...site.meta, keywords: [], software: { ...site.meta.software, npmUrl: undefined, marketplaceUrl: undefined } },
    };
    const app = buildJsonLd(bare)["@graph"].find((n) => n["@type"] === "SoftwareApplication") as JsonLdNode;
    expect(app).not.toHaveProperty("softwareVersion");
    expect(app).not.toHaveProperty("screenshot");
    expect(app).not.toHaveProperty("keywords");
    expect(app.sameAs).toEqual(["https://github.com/andrewconnell/slingshot"]);
  });

  it("is a parseable script whose values cannot close the tag", () => {
    const evil: SiteData = { ...site, meta: { ...site.meta, title: "</script><script>alert(1)</script>" } };
    const script = jsonLdScript(evil);
    const body = script.replace(/^<script type="application\/ld\+json">\n/, "").replace(/\n<\/script>$/, "");
    expect(body).not.toContain("<");
    expect(JSON.parse(body)["@graph"][1].name).toBe(evil.meta.title);
  });
});

describe("index.md", () => {
  const md = renderMarkdown(site);
  const { content } = site;

  it("starts with the product title and description", () => {
    expect(md.startsWith("# Slingshot: Shortlinks you own, run by your agents.\n\n> A self-hosted shortlink service")).toBe(true);
  });

  it("covers every section, step, feature, code snippet and link on the page", () => {
    const { content } = full;
    const out = renderMarkdown(full);
    const expected = [
      content.product.version,
      content.hero.announcement?.label,
      ...content.hero.actions.map((a) => a.label),
      content.hero.workflowLine,
      content.screenshot?.image.alt,
      content.screenshot?.caption,
      content.howItWorks?.title,
      content.howItWorks?.intro,
      ...(content.howItWorks?.steps.flatMap((s) => [s.title, s.text]) ?? []),
      content.architecture?.title,
      content.architecture?.intro,
      content.architecture?.diagram.source,
      content.architecture?.diagram.image.alt,
      content.features?.title,
      content.features?.intro,
      ...(content.features?.items.flatMap((i) => [i.title, i.text]) ?? []),
      content.quickStart?.title,
      content.quickStart?.intro,
      content.quickStart?.docsLink?.label,
      content.quickStart?.paths?.agent,
      content.quickStart?.paths?.manual,
      content.agent?.text,
      content.agent?.prompt,
      content.agent?.runbook.label,
      ...(content.usedOn?.sites.flatMap((s) => [s.name, s.href]) ?? []),
      content.footer.author.label,
      content.footer.license,
    ];
    for (const text of expected) {
      expect(text, "a field is missing from the content").toBeTruthy();
      expect(out).toContain(absoluteLinks(URL_, text as string));
    }
    for (const step of content.quickStart?.steps ?? []) {
      expect(out).toContain(absoluteLinks(URL_, step.text));
      for (const line of step.code?.value.split("\n") ?? []) expect(out).toContain(`    ${line}`);
    }
    for (const link of content.footer.links) expect(out).toContain(absoluteLinks(URL_, link));
  });

  it("has a heading for every section the page has, in page order", () => {
    const headings = [...md.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
    const titles = [content.howItWorks?.title, content.architecture?.title, content.features?.title, content.quickStart?.title];
    expect(headings).toEqual([...titles, content.faq?.title, "Links"]);
    expect([...renderMarkdown(full).matchAll(/^## (.+)$/gm)].map((m) => m[1])).toEqual([...titles, "Used on", content.faq?.title, "Links"]);
  });

  it("puts the agent path before the manual steps, with the prompt once", () => {
    const section = md.split(`\n## ${content.quickStart!.title}\n`)[1]!.split("\n## ")[0]!;
    expect([...section.matchAll(/^### (.+)$/gm)].map((m) => m[1])).toEqual(["Give it to your agent", "Do it yourself"]);
    expect(section.split(content.agent!.prompt)).toHaveLength(2);
    expect(section.indexOf(content.agent!.prompt)).toBeLessThan(section.indexOf("### Do it yourself"));
    expect(section.indexOf("### Do it yourself")).toBeLessThan(section.indexOf("1. "));
    expect(md.split(content.agent!.prompt)).toHaveLength(2);
  });

  it("keeps the agent section after the quick start without setup paths", () => {
    const quickStart = { ...content.quickStart!, paths: undefined };
    const out = renderMarkdown({ ...site, content: { ...content, architecture: undefined, quickStart } });
    const titles = [content.howItWorks!.title, content.features!.title, quickStart.title, content.agent!.title];
    expect([...out.matchAll(/^## (.+)$/gm)].map((m) => m[1])).toEqual([...titles, content.faq?.title, "Links"]);
    // the questions are the only ### headings
    expect(out.split(`\n## ${content.faq!.title}\n`)[0]).not.toMatch(/^### /m);
  });

  it("uses only absolute links", () => {
    for (const [, href] of md.matchAll(/\]\(([^)]+)\)/g)) expect(href).toMatch(/^https:\/\//);
  });

  it("numbers every ordered list item 1.", () => {
    expect(md).not.toMatch(/^\s*[2-9]\. /m);
  });

  it("renders a minimal page without optional sections", () => {
    const minimal: SiteData = {
      ...site,
      content: {
        product: { name: "Tool", tagline: "Does a thing", description: "It does a thing.", repoUrl: "https://github.com/x/tool" },
        hero: { actions: [{ label: "Go", href: "#go" }] },
        footer: { links: [], author: { label: "A", href: "https://a.example" }, license: "MIT" },
      },
      meta: { ...site.meta, software: { ...site.meta.software, npmUrl: undefined, marketplaceUrl: undefined } },
    };
    const out = renderMarkdown(minimal);
    expect(out).toContain("# Tool: Does a thing");
    expect(out).toContain("Built by [A](https://a.example). Released under the MIT license.");
    expect(out).not.toContain("npm:");
    expect([...out.matchAll(/^## (.+)$/gm)].map((m) => m[1])).toEqual(["Links"]);
  });

  it("leaves the nofollow marker out of index.md", () => {
    const howItWorks = { ...content.howItWorks!, intro: "[A](https://a.example/){rel=nofollow}, [B](https://b.example/)" };
    const out = renderMarkdown({ ...site, content: { ...content, howItWorks } });
    expect(out).toContain("[A](https://a.example/), [B](https://b.example/)");
    expect(out).not.toContain("{rel=");
  });

  it("shows a workflow line as YAML, and no install command", () => {
    const out = renderMarkdown({ ...site, content: { ...site.content, hero: { ...site.content.hero, workflowLine: "uses: a/b@v1" } } });
    expect(out).toContain("Add it to your workflow:\n\n```yaml\nuses: a/b@v1\n```");
    expect(out).not.toContain("Install and start:");
  });

  it("uses a longer fence when a snippet itself holds a fence", () => {
    const withFence: SiteData = { ...site, content: { ...site.content, hero: { ...site.content.hero, installCommand: "echo ```" } } };
    expect(renderMarkdown(withFence)).toContain("````bash\necho ```\n````");
  });
});

describe("robots.txt and sitemap.xml", () => {
  it("robots.txt points at the sitemap and carries the configured Content-Signal", () => {
    const robots = renderRobots(site);
    expect(robots.split("\n")[0]).toBe(`Sitemap: ${URL_}sitemap.xml`);
    expect(robots).toMatch(/^User-agent: \*\nContent-Signal: search=yes, ai-input=yes, ai-train=no\nAllow: \/$/m);
  });

  it("robots.txt follows a flipped signal", () => {
    expect(renderRobots({ ...site, meta: { ...site.meta, contentSignal: "search=yes, ai-input=yes, ai-train=yes" } })).toContain(
      "Content-Signal: search=yes, ai-input=yes, ai-train=yes",
    );
  });

  it("sitemap.xml is a flat urlset with the canonical URL", () => {
    const xml = renderSitemap(site);
    expect(xml).toMatch(/^<\?xml version="1.0" encoding="UTF-8"\?>\n<urlset xmlns="http:\/\/www.sitemaps.org\/schemas\/sitemap\/0.9">/);
    expect([...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1])).toEqual([URL_]);
    expect(xml).not.toContain("sitemapindex");
  });
});

describe("renderPage", () => {
  const template = `<html lang="en"><head>${MARKERS.head}</head><body>${MARKERS.body}<div id="root">${MARKERS.html}</div></body></html>`;

  it("fills the head, the agent links and the app, and sets the language", () => {
    const html = renderPage(template, "<main>$& app</main>", site);
    expect(html).toContain('<html lang="en-US">');
    expect(html).toContain("<title>");
    expect(html).toContain(agentLinks(site));
    expect(html).toContain('<div id="root"><main>$& app</main></div>');
    expect(html).not.toContain("<!--app-");
  });

  it.each([
    ["missing", template.replace(MARKERS.body, "")],
    ["repeated", template.replace(MARKERS.html, MARKERS.html + MARKERS.html)],
  ])("fails when a marker is %s", (_, broken) => {
    expect(() => renderPage(broken, "", site)).toThrow(/must contain <!--app-\w+--> exactly once/);
  });
});
