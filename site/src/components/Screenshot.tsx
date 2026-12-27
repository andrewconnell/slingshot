import type { ScreenshotSection } from "../content/types";
import { InlineText } from "./InlineText";
import { Container, ThemedImage } from "./primitives";

/**
 * The frame is a surface-colored mat with a strong border, so a light screenshot
 * still has an edge on the dark page and a dark one still has an edge on the cream page.
 */
export function Screenshot({ section }: { section: ScreenshotSection }) {
  return (
    <section aria-label="Screenshot" className="pb-20 sm:pb-28">
      <Container>
        <figure className="mx-auto max-w-5xl">
          <div className="rounded-[20px] border border-border-strong bg-surface p-2 shadow-frame sm:p-3">
            <ThemedImage
              image={section.image}
              className="h-auto w-full rounded-xl border border-border-subtle bg-card"
            />
          </div>
          {section.caption && (
            <figcaption className="mx-auto mt-5 max-w-2xl text-center text-sm leading-relaxed text-muted">
              <InlineText text={section.caption} />
            </figcaption>
          )}
        </figure>
      </Container>
    </section>
  );
}
