import type { FeaturesSection } from "../content/types";
import { Icon } from "./Icon";
import { InlineText } from "./InlineText";
import { Container, SectionHeading } from "./primitives";

export const FEATURES_ID = "features";

export function Features({ section }: { section: FeaturesSection }) {
  // Four cards sit 2 × 2; five or six sit in rows of three.
  const cols = section.items.length === 4 ? "lg:grid-cols-2" : "lg:grid-cols-3";
  return (
    <section id={FEATURES_ID} aria-labelledby={`${FEATURES_ID}-title`} className="py-20 sm:py-28">
      <Container>
        <SectionHeading id={FEATURES_ID} section={section} />
        <ul className={`mt-14 grid gap-4 sm:grid-cols-2 ${cols}`}>
          {section.items.map((item) => (
            <li key={item.title} className="rounded-2xl border border-border-subtle bg-card p-6 sm:p-7">
              {item.icon && (
                <span className="mb-5 flex size-11 items-center justify-center rounded-xl bg-chip text-accent">
                  <Icon name={item.icon} className="size-5.5" />
                </span>
              )}
              <h3 className="text-lg font-semibold tracking-tight">{item.title}</h3>
              <p className="mt-2 leading-relaxed text-muted">
                <InlineText text={item.text} />
              </p>
            </li>
          ))}
        </ul>
      </Container>
    </section>
  );
}
