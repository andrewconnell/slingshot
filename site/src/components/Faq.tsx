import type { FaqSection } from "../content/types";
import { InlineText } from "./InlineText";
import { Container, SectionHeading } from "./primitives";

export const FAQ_ID = "faq";

/** Every answer is open, so the page shows all that the JSON-LD says. */
export function Faq({ section }: { section: FaqSection }) {
  return (
    <section id={FAQ_ID} aria-labelledby={`${FAQ_ID}-title`} className="border-t border-border-subtle bg-surface py-20 sm:py-28">
      <Container>
        <SectionHeading id={FAQ_ID} section={section} />
        <div className="mt-14 grid gap-x-12 gap-y-10 md:grid-cols-2">
          {section.items.map((item) => (
            <div key={item.question}>
              <h3 className="text-lg font-semibold tracking-tight">{item.question}</h3>
              <p className="mt-2 leading-relaxed text-muted">
                <InlineText text={item.answer} />
              </p>
            </div>
          ))}
        </div>
      </Container>
    </section>
  );
}
