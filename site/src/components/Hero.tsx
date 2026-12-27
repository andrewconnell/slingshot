import { Fragment } from "react";
import type { AgentRunbook, Hero as HeroContent, Product } from "../content/types";
import { CommandChip, type CommandTab } from "./CommandChip";
import { Icon } from "./Icon";
import { InlineText } from "./InlineText";
import { ButtonLink, Container, isExternal } from "./primitives";

/** Stops a headline from breaking inside a hyphenated term like "DNS-as-code". */
function KeepHyphenatedWords({ text }: { text: string }) {
  return (
    <>
      {text.split(/(\S*-\S*)/).map((part, i) =>
        part.includes("-") ? (
          <span key={i} className="whitespace-nowrap">
            {part}
          </span>
        ) : (
          part
        ),
      )}
    </>
  );
}

/** A tagline of several sentences breaks between them first, so no line ends on a stray first word. */
function Tagline({ text }: { text: string }) {
  const sentences = text.split(/(?<=[.!?])\s+/);
  if (sentences.length === 1) return <KeepHyphenatedWords text={text} />;
  return (
    <>
      {sentences.map((sentence, i) => (
        <Fragment key={i}>
          {i > 0 && " "}
          <span className="inline-block">
            <KeepHyphenatedWords text={sentence} />
          </span>
        </Fragment>
      ))}
    </>
  );
}

interface HeroProps {
  product: Product;
  hero: HeroContent;
  agent?: AgentRunbook;
}

export function Hero({ product, hero, agent }: HeroProps) {
  const [primary, ...secondary] = hero.actions;
  const tabs: CommandTab[] = [];
  if (hero.installCommand)
    tabs.push({ label: "Terminal", value: hero.installCommand, kind: "command", copyLabel: "Copy install command", event: "site/copy_install_command" });
  if (hero.workflowLine)
    tabs.push({ label: "Workflow", value: hero.workflowLine, kind: "snippet", copyLabel: "Copy workflow line", event: "site/copy_workflow_line" });
  if (agent) tabs.push({ label: "Agent", value: agent.prompt, kind: "prompt", copyLabel: "Copy agent prompt", event: "site/copy_agent_prompt" });

  return (
    <section aria-labelledby="hero-title" className="pt-16 pb-12 sm:pt-24 sm:pb-16">
      <Container className="flex flex-col items-center text-center">
        {hero.announcement && (
          <a
            href={hero.announcement.href}
            {...(isExternal(hero.announcement.href) ? { target: "_blank", rel: "noopener noreferrer" } : {})}
            className="group mb-8 inline-flex min-h-9 items-center gap-2 rounded-full border border-border-strong bg-card py-1 pr-3 pl-1.5 text-sm text-muted transition-colors hover:text-content"
          >
            <span className="size-2 rounded-full bg-accent ml-1.5" aria-hidden="true" />
            {hero.announcement.label}
            <Icon name="arrow-right" className="size-4 transition-transform group-hover:translate-x-0.5" />
          </a>
        )}

        <h1 id="hero-title" className="max-w-4xl">
          <span className="block text-lg font-semibold text-muted sm:text-xl">{product.name}</span>
          {/* read as "Name: tagline" by screen readers and converters, not "NameTagline" */}
          <span className="sr-only">: </span>
          <span className="mt-3 block text-[40px] leading-[1.05] font-semibold tracking-[-0.035em] text-balance sm:text-6xl lg:text-7xl">
            <Tagline text={product.tagline} />
          </span>
        </h1>

        <p className="mt-6 max-w-2xl text-base leading-relaxed text-pretty text-muted sm:text-lg">
          <InlineText text={product.description} />
        </p>

        {/* buttons are navigation chrome: index.md lists the same links */}
        <div data-markdown-ignore="" className="mt-9 flex w-full flex-col items-stretch justify-center gap-3 sm:w-auto sm:flex-row sm:items-center">
          <ButtonLink link={primary} trailingIcon="arrow-right" />
          {secondary.map((action) => (
            <ButtonLink key={action.href} link={action} variant="secondary" icon={action.icon} />
          ))}
        </div>

        {tabs.length > 0 && <CommandChip tabs={tabs} className="mt-8 w-full max-w-xl" />}
      </Container>
    </section>
  );
}
