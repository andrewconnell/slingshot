// The page's JSON-LD: one @graph with the WebSite, the WebPage, the
// SoftwareApplication it is about, the quick start as a HowTo, the
// questions as a FAQPage, and the Person who wrote it. The
// Person's @id is the one andrewconnell.com uses, so crawlers join the
// two sites' graphs on it.
import type { SiteData } from "../content/types.ts";
import { absolute, plainText } from "./urls.ts";

/** The ids that the page gives the two sections. */
const QUICK_START_ID = "quick-start";
const FAQ_ID = "faq";

export type JsonLdNode = Record<string, unknown>;

export function buildJsonLd({ content, meta }: SiteData): { "@context": string; "@graph": JsonLdNode[] } {
  const { product } = content;
  const ids = {
    website: `${meta.url}#website`,
    webpage: `${meta.url}#webpage`,
    software: `${meta.url}#software`,
    image: `${meta.url}#primaryimage`,
    person: meta.author.id,
  };
  const sameAs = [product.repoUrl, meta.software.npmUrl, meta.software.marketplaceUrl].filter((u): u is string => !!u);

  const person: JsonLdNode = { "@type": "Person", "@id": ids.person, name: meta.author.name, url: meta.author.url };
  const website: JsonLdNode = {
    "@type": "WebSite",
    "@id": ids.website,
    url: meta.url,
    name: product.name,
    description: plainText(product.description),
    inLanguage: meta.language,
    publisher: { "@id": ids.person },
  };
  const image: JsonLdNode = {
    "@type": "ImageObject",
    "@id": ids.image,
    url: absolute(meta.url, meta.socialImage.src),
    contentUrl: absolute(meta.url, meta.socialImage.src),
    width: meta.socialImage.width,
    height: meta.socialImage.height,
    caption: meta.socialImage.alt,
  };
  const webpage: JsonLdNode = {
    "@type": "WebPage",
    "@id": ids.webpage,
    url: meta.url,
    name: meta.title,
    description: meta.description,
    inLanguage: meta.language,
    isPartOf: { "@id": ids.website },
    about: { "@id": ids.software },
    mainEntity: { "@id": ids.software },
    primaryImageOfPage: { "@id": ids.image },
    author: { "@id": ids.person },
  };
  const software: JsonLdNode = {
    "@type": "SoftwareApplication",
    "@id": ids.software,
    name: product.name,
    description: plainText(product.description),
    url: meta.url,
    applicationCategory: meta.software.applicationCategory,
    operatingSystem: meta.software.operatingSystem,
    ...(product.version ? { softwareVersion: product.version.replace(/^v/, "") } : {}),
    offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
    license: meta.software.license.href,
    isAccessibleForFree: true,
    author: { "@id": ids.person },
    publisher: { "@id": ids.person },
    image: { "@id": ids.image },
    ...(content.screenshot ? { screenshot: absolute(meta.url, content.screenshot.image.src) } : {}),
    ...(meta.keywords.length > 0 ? { keywords: meta.keywords.join(", ") } : {}),
    sameAs,
  };
  // the quick start's steps, as the page shows them
  const howTo: JsonLdNode[] = content.quickStart
    ? [
        {
          "@type": "HowTo",
          "@id": `${meta.url}#howto`,
          url: absolute(meta.url, `#${QUICK_START_ID}`),
          name: `Set up ${product.name}`,
          ...(content.quickStart.intro ? { description: plainText(content.quickStart.intro) } : {}),
          inLanguage: meta.language,
          isPartOf: { "@id": ids.webpage },
          about: { "@id": ids.software },
          step: content.quickStart.steps.map(({ text, code }, index) => ({
            "@type": "HowToStep",
            position: index + 1,
            text: [plainText(text), ...(code ? [code.value] : [])].join("\n\n"),
          })),
        },
      ]
    : [];
  const faq: JsonLdNode[] = content.faq
    ? [
        {
          "@type": "FAQPage",
          "@id": `${meta.url}#faq`,
          url: absolute(meta.url, `#${FAQ_ID}`),
          inLanguage: meta.language,
          isPartOf: { "@id": ids.webpage },
          mainEntity: content.faq.items.map(({ question, answer }) => ({
            "@type": "Question",
            name: question,
            acceptedAnswer: { "@type": "Answer", text: plainText(answer) },
          })),
        },
      ]
    : [];
  return { "@context": "https://schema.org", "@graph": [website, webpage, image, software, ...howTo, ...faq, person] };
}

/** The JSON-LD as a <script> body. `<` is escaped so no value can close the tag. */
export function jsonLdScript(data: SiteData): string {
  const json = JSON.stringify(buildJsonLd(data), null, 2).replace(/</g, "\\u003c");
  return `<script type="application/ld+json">\n${json}\n</script>`;
}
