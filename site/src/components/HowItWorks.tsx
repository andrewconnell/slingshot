import type { HowItWorksSection } from "../content/types";
import { Diagram } from "./Diagram";
import { InlineText } from "./InlineText";
import { Container, SectionHeading } from "./primitives";

export const HOW_IT_WORKS_ID = "how-it-works";

export function HowItWorks({ section }: { section: HowItWorksSection }) {
  const cols = section.steps.length >= 4 ? "lg:grid-cols-4" : "lg:grid-cols-3";
  return (
    <section
      id={HOW_IT_WORKS_ID}
      aria-labelledby={`${HOW_IT_WORKS_ID}-title`}
      className="border-y border-border-subtle bg-surface py-20 sm:py-28"
    >
      <Container>
        <SectionHeading id={HOW_IT_WORKS_ID} section={section} />
        {section.diagram && <Diagram diagram={section.diagram} />}
        <ol className={`mt-14 grid gap-x-8 gap-y-10 sm:grid-cols-2 ${cols}`}>
          {section.steps.map((step, i) => (
            <li key={step.title} className="relative">
              {/* Connector to the next step, on the one-row layout only. */}
              {i < section.steps.length - 1 && (
                <span
                  aria-hidden="true"
                  className="absolute top-5 left-14 hidden h-px w-[calc(100%-3rem)] bg-border-strong lg:block"
                />
              )}
              <span className="relative flex size-10 items-center justify-center rounded-full border-2 border-accent bg-card text-[15px] font-semibold">
                {i + 1}
              </span>
              <h3 className="mt-5 text-lg font-semibold tracking-tight">{step.title}</h3>
              <p className="mt-2 leading-relaxed text-muted">
                <InlineText text={step.text} />
              </p>
            </li>
          ))}
        </ol>
      </Container>
    </section>
  );
}
