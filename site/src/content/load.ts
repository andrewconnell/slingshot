// Builds the SiteData object from site/content/ at build time: site.yml
// (metadata, links, hero), sections/*.md (prose sections), llms.txt
// (the agent runbook), diagrams/ and images/, plus the document
// `includesFrom` names, whose blocks fill llms.txt. It runs in Node
// only — the Vite plugin in vite.config.mts serves the result to the
// app as a virtual module, and tools/prerender.mts uses it for the
// generated files — so the browser never parses YAML.
//
// Validation is strict: a missing field, a wrong type, an unknown key,
// an unknown placeholder, a missing image or a bad include fails the
// build with the file and the path of the bad value.
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { fillIncludes, readIncludes } from "../../../scripts/doc-includes.mts";
import { imageSize } from "./image-size.ts";
import { ContentError, parseBlocks, parseFrontMatter, parseSteps } from "./parse-markdown.ts";
import {
  ICON_NAMES,
  type AgentRunbook,
  type Analytics,
  type ArchitectureSection,
  type DiagramAsset,
  type FaqSection,
  type FeaturesSection,
  type HeroAction,
  type HowItWorksSection,
  type IconName,
  type ImageAsset,
  type Link,
  type QuickStartSection,
  type SiteContent,
  type SiteData,
  type SiteMeta,
  type UsedOnSection,
} from "./types.ts";

export { ContentError };

export interface LoadOptions {
  /** The site package folder: the one holding content/ and public/. */
  root: string;
  /** Replaces the version read from `product.versionFrom`, such as "v0.0.0" for stable screenshots. */
  version?: string | undefined;
  /** Whether this build emits analytics. See `analyticsEnv`. */
  analytics?: AnalyticsEnv | undefined;
}

/**
 * The environment variables that carry the analytics ids, named as the
 * repository variables the Pages deploy reads them from. Each is
 * optional, and an unset one leaves its system off.
 *
 * The patterns for GA4, Clarity and App Insights accept nothing that the
 * shared consent script would drop, because it drops a value silently.
 */
const ANALYTICS_IDS = {
  AHREFS_ANALYTICS_ID: [/^[A-Za-z0-9+/=_-]{8,128}$/, "an Ahrefs data key (letters, digits, + / = _ -)"],
  AZURE_APPINSIGHTS_CONNECTION_STRING: [
    /^InstrumentationKey=[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12};(\S*;)?IngestionEndpoint=https:\/\/\S+$/,
    "an App Insights connection string (InstrumentationKey=<guid>;IngestionEndpoint=https://...)",
  ],
  CLOUDFLARE_WEB_ANALYTICS_TOKEN: [/^[0-9a-f]{32}$/, "a Cloudflare Web Analytics token (32 lowercase hex characters)"],
  GOOGLE_ANALYTICS_ID: [/^G-[A-Z0-9]+$/, "a GA4 measurement id (G-, then capital letters and digits)"],
  MICROSOFT_CLARITY_ID: [/^[a-z0-9]+$/, "a Clarity project id (lowercase letters and digits)"],
} as const satisfies Record<string, readonly [RegExp, string]>;

export type AnalyticsVariable = keyof typeof ANALYTICS_IDS;
export const ANALYTICS_VARIABLES = Object.keys(ANALYTICS_IDS) as AnalyticsVariable[];

/** The build environment's part in analytics. */
export interface AnalyticsEnv {
  /** SITE_ANALYTICS=on. Off, the page carries no analytics whatever the ids are. */
  on: boolean;
  /** The ids that are set, not yet validated. */
  ids: Partial<Record<AnalyticsVariable, string>>;
}

/** Reads SITE_ANALYTICS and the ids. Only the exact value "on" turns analytics on. */
export function analyticsEnv(env: Record<string, string | undefined>): AnalyticsEnv {
  const ids: AnalyticsEnv["ids"] = {};
  for (const name of ANALYTICS_VARIABLES) {
    // the workflow passes an unset repository variable as an empty string,
    // and REPLACE_THIS holds the place of an id that does not exist yet
    const value = env[name]?.trim();
    if (value && value !== "REPLACE_THIS") ids[name] = value;
  }
  return { on: env.SITE_ANALYTICS?.trim() === "on", ids };
}

type Obj = Record<string, unknown>;

/** Walks untrusted YAML with a path, so every error says where it is. */
class Reader {
  readonly file: string;
  constructor(file: string) {
    this.file = file;
  }

  fail(path: string, message: string): never {
    throw new ContentError(`${this.file}: ${path ? `${path} ` : ""}${message}`);
  }

  obj(value: unknown, path: string, keys: readonly string[]): Obj {
    if (typeof value !== "object" || value === null || Array.isArray(value)) this.fail(path, "must be a mapping");
    const unknown = Object.keys(value).filter((k) => !keys.includes(k));
    if (unknown.length > 0) this.fail(path, `has unknown key${unknown.length > 1 ? "s" : ""}: ${unknown.join(", ")}`);
    return value as Obj;
  }

  str(o: Obj, key: string, path: string): string {
    const value = o[key];
    if (typeof value !== "string" || !value.trim()) this.fail(join2(path, key), "must be a non-empty string");
    return value.trim();
  }

  optStr(o: Obj, key: string, path: string): string | undefined {
    return o[key] === undefined ? undefined : this.str(o, key, path);
  }

  url(o: Obj, key: string, path: string, { relative = false } = {}): string {
    const value = this.str(o, key, path);
    const ok = /^https:\/\/[^\s/]+[^\s]*$/.test(value) || (relative && /^(#[a-z0-9-]+|[a-z0-9][a-z0-9./-]*)$/.test(value));
    if (!ok) this.fail(join2(path, key), relative ? `"${value}" must be an https URL, a #fragment or a site path` : `"${value}" must be an https URL`);
    return value;
  }

  list(o: Obj, key: string, path: string, { min = 1 } = {}): unknown[] {
    const value = o[key];
    if (!Array.isArray(value)) this.fail(join2(path, key), "must be a list");
    if (value.length < min) this.fail(join2(path, key), `must have at least ${min} item${min > 1 ? "s" : ""}`);
    return value;
  }

  link(value: unknown, path: string): Link {
    const o = this.obj(value, path, ["label", "href"]);
    return { label: this.str(o, "label", path), href: this.url(o, "href", path, { relative: true }) };
  }

  icon(value: unknown, path: string): IconName {
    if (!ICON_NAMES.includes(value as IconName)) this.fail(path, `"${String(value)}" is not an icon; use one of ${ICON_NAMES.join(", ")}`);
    return value as IconName;
  }
}

function join2(path: string, key: string): string {
  return path ? `${path}.${key}` : key;
}

const PLACEHOLDER = /\{\{\s*([a-z]+)\s*\}\}/g;

/** Fills {{name}} placeholders; an unknown name is an error. */
export function fillPlaceholders(text: string, values: Record<string, string | undefined>, file: string): string {
  return text.replace(PLACEHOLDER, (_, name: string) => {
    const value = values[name];
    if (value === undefined) throw new ContentError(`${file}: unknown or unset placeholder {{${name}}}`);
    return value;
  });
}

/** Reads `version` from a package.json, as "vX.Y.Z". */
function readVersion(root: string, from: string, file: string): string {
  const path = resolve(root, from);
  if (!existsSync(path)) throw new ContentError(`${file}: product.versionFrom: ${from} does not exist`);
  const version = (JSON.parse(readFileSync(path, "utf8")) as { version?: unknown }).version;
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+/.test(version)) {
    throw new ContentError(`${file}: product.versionFrom: ${from} has no semver "version"`);
  }
  return `v${version}`;
}

/** Where a content image lives: images/… under content/, anything else under public/. */
export function imageFile(root: string, src: string): string {
  return src.startsWith("images/") ? join(root, "content", src) : join(root, "public", src);
}

function image(r: Reader, root: string, value: unknown, path: string): ImageAsset {
  const o = r.obj(value, path, ["src", "srcDark", "alt"]);
  const src = r.url(o, "src", path, { relative: true });
  const srcDark = o.srcDark === undefined ? undefined : r.url(o, "srcDark", path, { relative: true });
  const alt = r.str(o, "alt", path);
  const sizeOf = (s: string, key: string) => {
    const file = imageFile(root, s);
    if (!existsSync(file)) r.fail(join2(path, key), `${s} not found (looked for ${file})`);
    return imageSize(readFileSync(file), s);
  };
  const size = sizeOf(src, "src");
  if (srcDark !== undefined) {
    const dark = sizeOf(srcDark, "srcDark");
    if (dark.width !== size.width || dark.height !== size.height) {
      r.fail(path, `src is ${size.width}x${size.height} but srcDark is ${dark.width}x${dark.height}; they must match`);
    }
  }
  return { src, ...(srcDark ? { srcDark } : {}), alt, ...size };
}

const DIAGRAM_KEYS = ["diagram", "diagramAlt"] as const;

/**
 * Reads a section's optional diagram: `diagram` names
 * content/diagrams/<name>.mmd and its two drawings, and `diagramAlt`
 * describes the flow. One key without the other is an error.
 */
export function diagram(r: Reader, root: string, data: Obj): DiagramAsset | undefined {
  if (DIAGRAM_KEYS.every((key) => data[key] === undefined)) return undefined;
  const name = r.str(data, "diagram", "");
  const alt = r.str(data, "diagramAlt", "");
  if (!/^[a-z0-9-]+$/.test(name)) r.fail("diagram", `"${name}" must be a name of lowercase letters, digits and dashes`);
  const file = `content/diagrams/${name}.mmd`;
  if (!existsSync(join(root, file))) r.fail("diagram", `${file} not found`);
  const drawing = (theme: string) => `images/diagram-${name}-${theme}.svg`;
  return {
    image: image(r, root, { src: drawing("light"), srcDark: drawing("dark"), alt }, "diagram"),
    source: readFileSync(join(root, file), "utf8").trimEnd(),
  };
}

function readSection(root: string, name: string, values: Record<string, string | undefined>) {
  const rel = `content/sections/${name}.md`;
  const path = join(root, rel);
  if (!existsSync(path)) return undefined;
  const text = fillPlaceholders(readFileSync(path, "utf8"), values, rel);
  return { rel, ...parseFrontMatter(text, rel) };
}

const SECTION_KEYS = ["title", "navLabel", "intro"] as const;

function intro(r: Reader, o: Obj) {
  const navLabel = r.optStr(o, "navLabel", "");
  const text = r.optStr(o, "intro", "");
  return { title: r.str(o, "title", ""), ...(navLabel ? { navLabel } : {}), ...(text ? { intro: text } : {}) };
}

const ANALYTICS_KEYS = ["cloudRole", "privacyNote"] as const;

/**
 * Validates the `analytics` block on every build, so a mistake in it
 * fails a pull request rather than only the deploy, and returns what this
 * build turns on: nothing unless `env.on` and at least one id is set.
 */
function loadAnalytics(r: Reader, value: unknown, env: AnalyticsEnv | undefined): Analytics | undefined {
  const ids = env?.on ? env.ids : {};
  for (const name of ANALYTICS_VARIABLES) {
    const id = ids[name];
    const [pattern, shape] = ANALYTICS_IDS[name];
    if (id !== undefined && !pattern.test(id)) throw new ContentError(`${name} must be ${shape}`);
  }
  const any = Object.keys(ids).length > 0;
  if (value === undefined || value === null) {
    // the footer note lives in the block, and the page must never run analytics it does not name
    if (any) r.fail("analytics", "is missing, but analytics ids are set; add the block with its cloudRole and privacyNote");
    return undefined;
  }
  const o = r.obj(value, "analytics", ANALYTICS_KEYS);
  const cloudRole = r.str(o, "cloudRole", "analytics");
  if (!/^[a-z0-9-]+$/.test(cloudRole)) r.fail("analytics.cloudRole", "must be lowercase letters, digits and hyphens");
  const privacyNote = r.str(o, "privacyNote", "analytics");
  if (!any) return undefined;

  const connectionString = ids.AZURE_APPINSIGHTS_CONNECTION_STRING;
  return {
    ...(ids.AHREFS_ANALYTICS_ID ? { ahrefsKey: ids.AHREFS_ANALYTICS_ID } : {}),
    ...(ids.CLOUDFLARE_WEB_ANALYTICS_TOKEN ? { cloudflareToken: ids.CLOUDFLARE_WEB_ANALYTICS_TOKEN } : {}),
    ...(ids.GOOGLE_ANALYTICS_ID ? { ga4Id: ids.GOOGLE_ANALYTICS_ID } : {}),
    ...(ids.MICROSOFT_CLARITY_ID ? { clarityId: ids.MICROSOFT_CLARITY_ID } : {}),
    ...(connectionString ? { appInsights: { connectionString, cloudRole } } : {}),
    privacyNote,
  };
}

export function loadSite({ root, version: versionOverride, analytics: analyticsOptions }: LoadOptions): SiteData {
  const file = "content/site.yml";
  const path = join(root, file);
  if (!existsSync(path)) throw new ContentError(`${file}: not found in ${root}`);
  // comment-only lines go first: they may mention {{placeholders}} as documentation
  const raw = readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => !/^\s*#/.test(line))
    .join("\n");

  // Pass 1: the values placeholders refer to, read before anything is filled in.
  let first: unknown;
  try {
    first = parseYaml(raw.replace(PLACEHOLDER, ""));
  } catch (err) {
    throw new ContentError(`${file}: not valid YAML: ${(err as Error).message}`);
  }
  const r: Reader = new Reader(file);
  const top0 = r.obj(first, "", [
    "url",
    "language",
    "title",
    "description",
    "keywords",
    "contentSignal",
    "socialImage",
    "themeColor",
    "product",
    "software",
    "author",
    "hero",
    "agent",
    "screenshot",
    "usedOn",
    "footer",
    "analytics",
    "includesFrom",
  ]);
  const url = r.url(top0, "url", "");
  if (!url.endsWith("/")) r.fail("url", "must end with /");
  const product0 = r.obj(top0.product, "product", ["name", "tagline", "description", "version", "versionFrom", "repoUrl", "sponsorUrl", "logo"]);
  const software0 = r.obj(top0.software, "software", ["applicationCategory", "operatingSystem", "npmUrl", "marketplaceUrl", "license"]);
  if (product0.version !== undefined && product0.versionFrom !== undefined) r.fail("product", "set version or versionFrom, not both");
  const fileVersion =
    product0.versionFrom !== undefined
      ? readVersion(root, r.str(product0, "versionFrom", "product"), file)
      : r.optStr(product0, "version", "product");
  const version = versionOverride ?? fileVersion;
  const values = {
    url,
    repo: r.url(product0, "repoUrl", "product"),
    npm: software0.npmUrl === undefined ? undefined : r.url(software0, "npmUrl", "software"),
    marketplace: software0.marketplaceUrl === undefined ? undefined : r.url(software0, "marketplaceUrl", "software"),
    version,
  };

  // Pass 2: everything, placeholders filled.
  const top = r.obj(parseYaml(fillPlaceholders(raw, values, file)), "", Object.keys(top0));
  const product1 = r.obj(top.product, "product", Object.keys(product0));
  const hero1 = r.obj(top.hero, "hero", ["announcement", "actions", "installCommand", "workflowLine"]);
  const actions = r.list(hero1, "actions", "hero").map((a, i): HeroAction => {
    const p = `hero.actions[${i}]`;
    const o = r.obj(a, p, ["label", "href", "icon"]);
    const link = r.link({ label: o.label, href: o.href }, p);
    return o.icon === undefined ? link : { ...link, icon: r.icon(o.icon, `${p}.icon`) };
  }) as [HeroAction, ...HeroAction[]];
  const installCommand = r.optStr(hero1, "installCommand", "hero");
  const workflowLine = r.optStr(hero1, "workflowLine", "hero");
  if (installCommand && workflowLine) r.fail("hero", "set installCommand or workflowLine, not both");

  let agent: AgentRunbook | undefined;
  if (top.agent !== undefined) {
    const o = r.obj(top.agent, "agent", ["title", "text", "prompt", "runbook"]);
    agent = { title: r.str(o, "title", "agent"), text: r.str(o, "text", "agent"), prompt: r.str(o, "prompt", "agent"), runbook: r.link(o.runbook, "agent.runbook") };
  }

  let usedOn: UsedOnSection | undefined;
  if (top.usedOn !== undefined) {
    const o = r.obj(top.usedOn, "usedOn", ["title", "sites"]);
    const title = r.optStr(o, "title", "usedOn");
    usedOn = {
      ...(title ? { title } : {}),
      sites: r.list(o, "sites", "usedOn").map((s, i) => {
        const p = `usedOn.sites[${i}]`;
        const so = r.obj(s, p, ["name", "href", "logo"]);
        const site = { name: r.str(so, "name", p), href: r.url(so, "href", p) };
        return so.logo === undefined ? site : { ...site, logo: image(r, root, so.logo, `${p}.logo`) };
      }),
    };
  }

  const author1 = r.obj(top.author, "author", ["name", "url", "id", "twitter"]);
  const software1 = r.obj(top.software, "software", Object.keys(software0));
  const license = r.link(software1.license, "software.license");
  const footer1 = r.obj(top.footer, "footer", ["links"]);
  const footerLinks = r.list(footer1, "links", "footer", { min: 0 }).map((l, i) => {
    if (typeof l !== "string" || !l.trim()) r.fail(`footer.links[${i}]`, "must be a non-empty string");
    return l.trim();
  });

  let screenshot: SiteContent["screenshot"];
  if (top.screenshot !== undefined) {
    const o = r.obj(top.screenshot, "screenshot", ["image", "caption"]);
    const caption = r.optStr(o, "caption", "screenshot");
    screenshot = { image: image(r, root, o.image, "screenshot.image"), ...(caption ? { caption } : {}) };
  }

  const analytics = loadAnalytics(r, top.analytics, analyticsOptions);

  const sections = loadSections(root, values);
  if (sections.quickStart?.paths && !agent) {
    throw new ContentError(`content/sections/quick-start.md: paths needs the agent block in ${file}`);
  }

  const content: SiteContent = {
    product: {
      name: r.str(product1, "name", "product"),
      tagline: r.str(product1, "tagline", "product"),
      description: r.str(product1, "description", "product"),
      ...(version ? { version } : {}),
      ...(product1.logo !== undefined ? { logo: image(r, root, product1.logo, "product.logo") } : {}),
      repoUrl: values.repo,
      ...(product1.sponsorUrl !== undefined ? { sponsorUrl: r.url(product1, "sponsorUrl", "product") } : {}),
    },
    hero: {
      ...(hero1.announcement !== undefined ? { announcement: r.link(hero1.announcement, "hero.announcement") } : {}),
      actions,
      ...(installCommand ? { installCommand } : {}),
      ...(workflowLine ? { workflowLine } : {}),
    },
    ...(agent ? { agent } : {}),
    ...(screenshot ? { screenshot } : {}),
    ...sections,
    ...(usedOn ? { usedOn } : {}),
    footer: {
      links: footerLinks,
      author: { label: r.str(author1, "name", "author"), href: r.url(author1, "url", "author") },
      license: license.label,
      licenseUrl: license.href,
    },
    ...(analytics ? { analytics } : {}),
  };

  const theme = r.obj(top.themeColor, "themeColor", ["light", "dark"]);
  const keywords = r.list(top, "keywords", "", { min: 0 }).map((k, i) => {
    if (typeof k !== "string" || !k.trim()) r.fail(`keywords[${i}]`, "must be a non-empty string");
    return k.trim();
  });
  const signal = r.str(top, "contentSignal", "");
  if (!/^[a-z-]+=(yes|no)(, *[a-z-]+=(yes|no))*$/.test(signal)) {
    r.fail("contentSignal", `"${signal}" must look like "search=yes, ai-input=yes, ai-train=no"`);
  }
  const socialImage = image(r, root, top.socialImage, "socialImage");
  const twitter = r.optStr(author1, "twitter", "author");
  if (twitter !== undefined && !/^@\w+$/.test(twitter)) r.fail("author.twitter", `"${twitter}" must be an @handle`);

  const meta: SiteMeta = {
    url,
    language: r.str(top, "language", ""),
    title: r.str(top, "title", ""),
    description: r.str(top, "description", ""),
    contentSignal: signal,
    socialImage,
    themeColor: { light: r.str(theme, "light", "themeColor"), dark: r.str(theme, "dark", "themeColor") },
    keywords,
    software: {
      applicationCategory: r.str(software1, "applicationCategory", "software"),
      operatingSystem: r.str(software1, "operatingSystem", "software"),
      ...(values.npm ? { npmUrl: values.npm } : {}),
      ...(values.marketplace ? { marketplaceUrl: values.marketplace } : {}),
      license,
    },
    author: {
      name: content.footer.author.label,
      url: content.footer.author.href,
      id: r.url(author1, "id", "author"),
      ...(twitter ? { twitter } : {}),
    },
  };

  const llmsFile = "content/llms.txt";
  const llmsPath = join(root, llmsFile);
  if (!existsSync(llmsPath)) throw new ContentError(`${llmsFile}: not found`);
  const from = r.optStr(top, "includesFrom", "");
  const includesFile = from === undefined ? undefined : resolve(root, from);
  if (includesFile !== undefined && !existsSync(includesFile)) r.fail("includesFrom:", `${from} does not exist`);
  // placeholders first, so included text is copied as written
  let llms = fillPlaceholders(readFileSync(llmsPath, "utf8"), values, llmsFile);
  if (!llms.startsWith("# ")) throw new ContentError(`${llmsFile}: must start with a "# " title (llmstxt.org)`);
  try {
    // without includesFrom there are no blocks, so any reference fails
    const blocks = includesFile === undefined ? new Map<string, string>() : readIncludes(readFileSync(includesFile, "utf8"), from!);
    llms = fillIncludes(llms, llmsFile, blocks);
  } catch (err) {
    throw new ContentError((err as Error).message);
  }

  return { content, meta, llms, ...(includesFile ? { includesFile } : {}) };
}

function loadSections(root: string, values: Record<string, string | undefined>): Partial<SiteContent> {
  const out: Partial<SiteContent> = {};

  const how = readSection(root, "how-it-works", values);
  if (how) {
    const r: Reader = new Reader(how.rel);
    const o = r.obj(how.data, "front matter", [...SECTION_KEYS, ...DIAGRAM_KEYS]);
    const drawn = diagram(r, root, o);
    const steps = parseBlocks(how.body, how.rel, how.bodyLine).map((b) => {
      if (Object.keys(b.attrs).length > 0) r.fail("", `"${b.title}" takes no {…} attributes`);
      return { title: b.title, text: b.text };
    });
    out.howItWorks = { ...intro(r, o), ...(drawn ? { diagram: drawn } : {}), steps } satisfies HowItWorksSection;
  }

  const architecture = readSection(root, "architecture", values);
  if (architecture) {
    const r: Reader = new Reader(architecture.rel);
    const o = r.obj(architecture.data, "front matter", [...SECTION_KEYS, ...DIAGRAM_KEYS]);
    if (architecture.body.trim()) r.fail("", "must be front matter only");
    // the diagram is the section, so here it is required
    const drawn = diagram(r, root, o) ?? r.fail("diagram", "must be a non-empty string");
    out.architecture = { ...intro(r, o), diagram: drawn } satisfies ArchitectureSection;
  }

  const features = readSection(root, "features", values);
  if (features) {
    const r: Reader = new Reader(features.rel);
    const o = r.obj(features.data, "front matter", SECTION_KEYS);
    const items = parseBlocks(features.body, features.rel, features.bodyLine).map((b) => {
      const { icon, ...rest } = b.attrs;
      if (Object.keys(rest).length > 0) r.fail("", `"${b.title}" has unknown attributes: ${Object.keys(rest).join(", ")}`);
      return { title: b.title, text: b.text, ...(icon ? { icon: r.icon(icon, `"${b.title}" icon`) } : {}) };
    });
    out.features = { ...intro(r, o), items } satisfies FeaturesSection;
  }

  const quick = readSection(root, "quick-start", values);
  if (quick) {
    const r: Reader = new Reader(quick.rel);
    const o = r.obj(quick.data, "front matter", [...SECTION_KEYS, "docsLink", "paths"]);
    const steps = parseSteps(quick.body, quick.rel, quick.bodyLine);
    let paths: QuickStartSection["paths"];
    if (o.paths !== undefined) {
      const p = r.obj(o.paths, "paths", ["agent", "manual"]);
      paths = { agent: r.str(p, "agent", "paths"), manual: r.str(p, "manual", "paths") };
    }
    out.quickStart = {
      ...intro(r, o),
      steps,
      ...(o.docsLink !== undefined ? { docsLink: r.link(o.docsLink, "docsLink") } : {}),
      ...(paths ? { paths } : {}),
    } satisfies QuickStartSection;
  }

  const faq = readSection(root, "faq", values);
  if (faq) {
    const r: Reader = new Reader(faq.rel);
    const o = r.obj(faq.data, "front matter", SECTION_KEYS);
    const items = parseBlocks(faq.body, faq.rel, faq.bodyLine).map((b) => {
      if (Object.keys(b.attrs).length > 0) r.fail("", `"${b.title}" takes no {…} attributes`);
      if (!b.title.endsWith("?")) r.fail("", `"${b.title}" must be a question that ends with "?"`);
      return { question: b.title, answer: b.text };
    });
    out.faq = { ...intro(r, o), items } satisfies FaqSection;
  }
  return out;
}
