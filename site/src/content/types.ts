/**
 * The whole content object for one product site.
 *
 * In the real project this is assembled at build time from `site.yml`,
 * the Markdown files under `sections/`, and the `images/` folder.
 * Every section except `hero` is optional: when its object is missing,
 * the section, its header link and its footer mentions are all omitted.
 *
 * Inline text fields accept a small Markdown subset: `code`, **bold**
 * and [links](https://example.com). See `InlineText`.
 */
export interface SiteContent {
  product: Product;
  hero: Hero;
  /** Optional agent path: an llms.txt runbook plus a prompt to hand an agent. */
  agent?: AgentRunbook;
  screenshot?: ScreenshotSection;
  howItWorks?: HowItWorksSection;
  architecture?: ArchitectureSection;
  features?: FeaturesSection;
  quickStart?: QuickStartSection;
  usedOn?: UsedOnSection;
  faq?: FaqSection;
  footer: Footer;
  /**
   * The analytics the page loads. Set only when the build runs with
   * SITE_ANALYTICS=on and at least one analytics id, so a normal
   * build, the tests and the visual baselines carry no analytics at all.
   */
  analytics?: Analytics;
}

/**
 * The analytics systems a production build turned on, one per id it was
 * given, and the footer note about them. The ids are public by design:
 * they ship in the page.
 */
export interface Analytics {
  /** Ahrefs Web Analytics data key: the `data-key` of analytics.js. */
  ahrefsKey?: string;
  /** Cloudflare Web Analytics site token, the `token` in `data-cf-beacon`. */
  cloudflareToken?: string;
  /** Google Analytics 4 measurement id. Run by the shared consent script. */
  ga4Id?: string;
  /** Microsoft Clarity project id. Run by the shared consent script. */
  clarityId?: string;
  /** Application Insights, and the role that tells this site apart in it. Run by the shared consent script. */
  appInsights?: { connectionString: string; cloudRole: string };
  /** The footer note. A newline starts its line of links. Inline Markdown allowed. */
  privacyNote: string;
}

export interface Product {
  /** Product name, shown in the header and above the hero headline. */
  name: string;
  /** One-line tagline. Becomes the hero headline. */
  tagline: string;
  /** Two-sentence description under the headline. Inline Markdown allowed. */
  description: string;
  /** Optional version string shown as a badge in the header, such as "v1.0.1". */
  version?: string;
  /** Optional wordmark or logo. When missing, the header shows the name as text. */
  logo?: ImageAsset;
  /** The GitHub repository URL. Used by the header icon and the hero secondary button. */
  repoUrl: string;
  /** Optional sponsorship page. When set, the header links end with "Support". */
  sponsorUrl?: string;
}

export interface Hero {
  /** Optional small link above the headline, for a release or announcement. */
  announcement?: Link;
  /**
   * Buttons, in order. The first is the primary button and gets a trailing arrow;
   * the rest are secondary. Point one at "#quick-start" to jump to that section.
   */
  actions: [HeroAction, ...HeroAction[]];
  /**
   * Optional install command shown in a code chip with a copy button.
   * When `agent` is also set, the chip gets two tabs: the command and the agent prompt.
   */
  installCommand?: string;
  /**
   * Optional workflow line, such as "uses: owner/action@v1", for a product
   * with no command to run. It takes the install command's place in the
   * chip; set one of the two, not both.
   */
  workflowLine?: string;
}

export interface HeroAction extends Link {
  /** Optional leading icon on secondary buttons. */
  icon?: IconName;
}

export interface AgentRunbook {
  /**
   * Card heading in the quick start sidebar, such as "Using an agent?".
   * With `QuickStartSection.paths`, `paths.agent` heads the card instead.
   */
  title: string;
  /** One or two sentences under the heading. Inline Markdown allowed. */
  text: string;
  /** The prompt a visitor copies into their agent. Use the absolute llms.txt URL. */
  prompt: string;
  /** Link to the runbook itself, usually "llms.txt" at the site root. */
  runbook: Link;
}

export interface ScreenshotSection {
  image: ImageAsset;
  /** Caption under the frame. Inline Markdown allowed. */
  caption?: string;
}

export interface SectionIntro {
  /** Section heading. */
  title: string;
  /** Optional short label for the header link. Defaults to `title`. */
  navLabel?: string;
  /** Optional sentence or two beside the heading. Inline Markdown allowed. */
  intro?: string;
}

export interface HowItWorksSection extends SectionIntro {
  /** Optional diagram above the steps. */
  diagram?: DiagramAsset;
  /** 3 or 4 steps read best. */
  steps: Step[];
}

export interface ArchitectureSection extends SectionIntro {
  /** The whole body of the section, under the intro. */
  diagram: DiagramAsset;
}

export interface Step {
  title: string;
  /** One sentence. Inline Markdown allowed. */
  text: string;
}

export interface FeaturesSection extends SectionIntro {
  /** 4 to 6 cards read best. */
  items: Feature[];
}

export interface Feature {
  title: string;
  /** One or two sentences. Inline Markdown allowed. */
  text: string;
  icon?: IconName;
}

export interface QuickStartSection extends SectionIntro {
  /** 3 to 5 steps read best. */
  steps: QuickStartStep[];
  /** Closing link to the full docs. */
  docsLink?: Link;
  /**
   * Optional headings for two setup paths. With them the agent path
   * comes first, at full width, then the steps. Needs `agent`.
   */
  paths?: SetupPaths;
}

export interface SetupPaths {
  /** Heading of the agent path: the prompt and the runbook link. */
  agent: string;
  /** Heading of the steps. */
  manual: string;
}

export interface QuickStartStep {
  /** One sentence. Inline Markdown allowed. */
  text: string;
  /** Optional code block with a copy button. */
  code?: CodeSnippet;
}

export interface CodeSnippet {
  /** The code, exactly as it should be copied. */
  value: string;
  /** Optional language label shown above the block, such as "bash" or "yaml". */
  language?: string;
}

export interface FaqSection extends SectionIntro {
  /** 4 to 6 questions read best. */
  items: FaqItem[];
}

export interface FaqItem {
  /** Plain text that ends with "?". */
  question: string;
  /** One paragraph. Inline Markdown allowed. */
  answer: string;
}

export interface UsedOnSection {
  /** Defaults to "Used on". */
  title?: string;
  sites: UsedOnSite[];
}

export interface UsedOnSite {
  name: string;
  href: string;
  /** Optional logo. Give a dark variant when the light one disappears on dark backgrounds. */
  logo?: ImageAsset;
}

export interface Footer {
  /**
   * Footer link list. Each item is inline Markdown, so an item can carry context
   * around its links: "Our tool on [GitHub](https://…)".
   */
  links: string[];
  /** "Built by …" credit. */
  author: Link;
  /** License name, such as "MIT". Linked when `licenseUrl` is set. */
  license: string;
  licenseUrl?: string;
}

export interface Link {
  label: string;
  href: string;
}

export interface ImageAsset {
  /** Path relative to the site root, such as "images/plan.png". */
  src: string;
  /** Optional variant for the dark theme. */
  srcDark?: string;
  alt: string;
  /** Intrinsic size, so the page reserves the space and does not jump. */
  width: number;
  height: number;
}

/** A diagram drawn from Mermaid source by `npm run diagrams`. */
export interface DiagramAsset {
  /** The drawing for each theme. Its alt text describes the flow. */
  image: ImageAsset;
  /** The Mermaid source, for index.md. */
  source: string;
}

/** Icons available to feature cards. Add a name here and a drawing in Icon.tsx. */
export const ICON_NAMES = [
  "github",
  "bot",
  "layers",
  "shield",
  "merge",
  "radar",
  "download",
  "terminal",
  "lock",
  "bolt",
  "book",
] as const;

export type IconName = (typeof ICON_NAMES)[number];

/**
 * Everything the build knows about the site: the page content the React
 * app renders, plus the metadata only the generated files use (head tags,
 * JSON-LD, robots.txt, sitemap.xml, llms.txt, index.md).
 */
export interface SiteData {
  content: SiteContent;
  meta: SiteMeta;
  /**
   * The agent runbook, served as /llms.txt. Placeholders and includes
   * are already filled in.
   */
  llms: string;
  /** Absolute path of the `includesFrom` document, for the dev server to watch. */
  includesFile?: string;
}

export interface SiteMeta {
  /** Canonical URL of the page, with a trailing slash. */
  url: string;
  /** BCP 47 language tag, such as "en-US". */
  language: string;
  /** The <title> and og:title. */
  title: string;
  /** Meta description and og:description. */
  description: string;
  /** The Content-Signal value for robots.txt, such as "search=yes, ai-input=yes, ai-train=no". */
  contentSignal: string;
  /** The 1200 x 630 social card, relative to the site root. */
  socialImage: ImageAsset;
  themeColor: { light: string; dark: string };
  keywords: string[];
  software: SoftwareMeta;
  author: AuthorMeta;
}

export interface SoftwareMeta {
  applicationCategory: string;
  operatingSystem: string;
  npmUrl?: string;
  marketplaceUrl?: string;
  license: Link;
}

export interface AuthorMeta {
  name: string;
  url: string;
  /** The JSON-LD @id of the author's Person node. */
  id: string;
  /** X handle with the leading @, for twitter:site and twitter:creator. */
  twitter?: string;
}
