// index.md: the page as Markdown, for agents (<link rel="alternate"
// type="text/markdown">). It is built from the same SiteData as the
// React page, section by section in page order, so the two cannot drift.
// Content text is already inline Markdown; only its links are made
// absolute, because the file is read away from the page.
import type { AgentRunbook, DiagramAsset, SiteData } from "../content/types.ts";
import { LLMS_PATH } from "./head.ts";
import { absolute, absoluteLinks } from "./urls.ts";

/** Indents every line of a block by four spaces, for content nested under a list item. */
function indent(text: string): string {
  return text
    .split("\n")
    .map((line) => (line ? `    ${line}` : line))
    .join("\n");
}

function fence(value: string, language = ""): string {
  const ticks = value.includes("```") ? "````" : "```";
  return `${ticks}${language}\n${value}\n${ticks}`;
}

/**
 * The Mermaid source, which agents read and GitHub draws, then its
 * description.
 */
function diagramBlocks({ image, source }: DiagramAsset): string[] {
  return [fence(source, "mermaid"), image.alt];
}

export function renderMarkdown({ content, meta }: SiteData): string {
  const abs = (text: string) => absoluteLinks(meta.url, text);
  const url = (href: string) => absolute(meta.url, href);
  const { product, hero, agent, screenshot, howItWorks, architecture, features, quickStart, usedOn, faq, footer, analytics } = content;
  const out: string[] = [];

  out.push(`# ${product.name}: ${product.tagline}`);
  out.push(`> ${abs(product.description).replace(/\n/g, " ")}`);

  const facts = [
    ...(product.version ? [`- Version: ${product.version}`] : []),
    `- Source: ${product.repoUrl}`,
    ...(meta.software.npmUrl ? [`- npm: ${meta.software.npmUrl}`] : []),
    ...(meta.software.marketplaceUrl ? [`- GitHub Marketplace: ${meta.software.marketplaceUrl}`] : []),
    `- Agent runbook: ${url(LLMS_PATH)}`,
    `- License: [${meta.software.license.label}](${url(meta.software.license.href)})`,
  ];
  out.push(facts.join("\n"));

  if (hero.announcement) out.push(`[${hero.announcement.label}](${url(hero.announcement.href)})`);
  const actions = hero.actions.map((a) => `- [${a.label}](${url(a.href)})`);
  out.push(actions.join("\n"));
  if (hero.installCommand) out.push(`Install and start:\n\n${fence(hero.installCommand, "bash")}`);
  if (hero.workflowLine) out.push(`Add it to your workflow:\n\n${fence(hero.workflowLine, "yaml")}`);

  if (screenshot) {
    out.push(`![${screenshot.image.alt}](${url(screenshot.image.src)})`);
    if (screenshot.caption) out.push(abs(screenshot.caption));
  }

  if (howItWorks) {
    out.push(`## ${howItWorks.title}`);
    if (howItWorks.intro) out.push(abs(howItWorks.intro));
    if (howItWorks.diagram) out.push(...diagramBlocks(howItWorks.diagram));
    out.push(howItWorks.steps.map((s) => `1. **${s.title}.** ${abs(s.text)}`).join("\n"));
  }

  if (architecture) {
    out.push(`## ${architecture.title}`);
    if (architecture.intro) out.push(abs(architecture.intro));
    out.push(...diagramBlocks(architecture.diagram));
  }

  if (features) {
    out.push(`## ${features.title}`);
    if (features.intro) out.push(abs(features.intro));
    out.push(features.items.map((f) => `- **${f.title}.** ${abs(f.text)}`).join("\n"));
  }

  const agentBlocks = ({ text, prompt, runbook }: AgentRunbook) => [
    abs(text),
    `Prompt to give your agent:\n\n${fence(prompt)}`,
    `[${runbook.label}](${url(runbook.href)})`,
  ];
  // with two setup paths the agent's comes first, inside the quick start
  const paths = agent ? quickStart?.paths : undefined;

  if (quickStart) {
    out.push(`## ${quickStart.title}`);
    if (quickStart.intro) out.push(abs(quickStart.intro));
    if (agent && paths) out.push(`### ${paths.agent}`, ...agentBlocks(agent), `### ${paths.manual}`);
    out.push(
      quickStart.steps
        .map((s) => {
          const code = s.code ? `\n\n${indent(fence(s.code.value, s.code.language))}` : "";
          return `1. ${abs(s.text)}${code}`;
        })
        .join("\n\n"),
    );
    if (quickStart.docsLink) out.push(`[${quickStart.docsLink.label}](${url(quickStart.docsLink.href)})`);
  }

  if (agent && !paths) out.push(`## ${agent.title}`, ...agentBlocks(agent));

  if (usedOn && usedOn.sites.length > 0) {
    out.push(`## ${usedOn.title ?? "Used on"}`);
    out.push(usedOn.sites.map((s) => `- [${s.name}](${s.href})`).join("\n"));
  }

  if (faq) {
    out.push(`## ${faq.title}`);
    if (faq.intro) out.push(abs(faq.intro));
    for (const { question, answer } of faq.items) out.push(`### ${question}`, abs(answer));
  }

  out.push("## Links");
  if (footer.links.length > 0) out.push(footer.links.map((l) => `- ${abs(l)}`).join("\n"));
  const license = footer.licenseUrl ? `[${footer.license} license](${url(footer.licenseUrl)})` : `${footer.license} license`;
  out.push(`Built by [${footer.author.label}](${footer.author.href}). Released under the ${license}.`);
  if (analytics) out.push(abs(analytics.privacyNote).replace(/\n/g, " "));

  return `${out.join("\n\n")}\n`;
}
