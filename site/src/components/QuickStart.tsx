import type { AgentRunbook, QuickStartSection, QuickStartStep, SetupPaths } from "../content/types";
import { AgentCard } from "./AgentCard";
import { CodeBlock } from "./CodeBlock";
import { InlineText } from "./InlineText";
import { ButtonLink, Container, SectionHeading } from "./primitives";

export const QUICK_START_ID = "quick-start";

function Steps({ steps }: { steps: QuickStartStep[] }) {
  return (
    <ol className="space-y-10">
      {steps.map((step, i) => (
        <li key={i} className="grid grid-cols-[2.5rem_minmax(0,1fr)] gap-x-4">
          <span className="flex size-10 items-center justify-center rounded-full border-2 border-accent bg-card text-[15px] font-semibold">
            {i + 1}
          </span>
          <div className="space-y-4 pt-1.5">
            <p className="leading-relaxed">
              <InlineText text={step.text} />
            </p>
            {step.code && <CodeBlock code={step.code} />}
          </div>
        </li>
      ))}
    </ol>
  );
}

/** Two paths, stacked: the agent's at full width, then the steps. */
function SetupPathsSection({ section, paths, agent }: { section: QuickStartSection; paths: SetupPaths; agent: AgentRunbook }) {
  return (
    <section
      id={QUICK_START_ID}
      aria-labelledby={`${QUICK_START_ID}-title`}
      className="border-y border-border-subtle bg-surface py-20 sm:py-28"
    >
      <Container>
        <SectionHeading id={QUICK_START_ID} section={section} />
        <div className="mt-14">
          <AgentCard agent={agent} title={paths.agent} />
        </div>
        <div className="mt-16 max-w-3xl">
          <h3 className="mb-8 text-2xl font-semibold tracking-tight">{paths.manual}</h3>
          <Steps steps={section.steps} />
          {section.docsLink && (
            <div className="mt-12">
              <ButtonLink link={section.docsLink} variant="secondary" icon="book" />
            </div>
          )}
        </div>
      </Container>
    </section>
  );
}

export function QuickStart({ section, agent }: { section: QuickStartSection; agent?: AgentRunbook }) {
  // the loader refuses paths without an agent block
  if (section.paths && agent) return <SetupPathsSection section={section} paths={section.paths} agent={agent} />;
  return (
    <section
      id={QUICK_START_ID}
      aria-labelledby={`${QUICK_START_ID}-title`}
      className="border-y border-border-subtle bg-surface py-20 sm:py-28"
    >
      <Container className="grid gap-12 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.5fr)] lg:gap-16">
        <div className="lg:sticky lg:top-28 lg:self-start">
          <h2 id={`${QUICK_START_ID}-title`} className="text-3xl font-semibold tracking-tight sm:text-4xl">
            {section.title}
          </h2>
          {section.intro && (
            <p className="mt-4 leading-relaxed text-muted sm:text-lg">
              <InlineText text={section.intro} />
            </p>
          )}
          {section.docsLink && (
            <div className="mt-8 hidden lg:block">
              <ButtonLink link={section.docsLink} variant="secondary" icon="book" />
            </div>
          )}
          {agent && (
            <div className="mt-8">
              <AgentCard agent={agent} />
            </div>
          )}
        </div>

        <div>
          <Steps steps={section.steps} />
          {section.docsLink && (
            <div className="mt-12 lg:hidden">
              <ButtonLink link={section.docsLink} variant="secondary" icon="book" />
            </div>
          )}
        </div>
      </Container>
    </section>
  );
}
