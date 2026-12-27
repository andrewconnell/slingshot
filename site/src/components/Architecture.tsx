import type { ArchitectureSection } from "../content/types";
import { Diagram } from "./Diagram";
import { Container, SectionHeading } from "./primitives";

export const ARCHITECTURE_ID = "architecture";

export function Architecture({ section }: { section: ArchitectureSection }) {
  return (
    <section id={ARCHITECTURE_ID} aria-labelledby={`${ARCHITECTURE_ID}-title`} className="py-20 sm:py-28">
      <Container>
        <SectionHeading id={ARCHITECTURE_ID} section={section} />
        <Diagram diagram={section.diagram} />
      </Container>
    </section>
  );
}
