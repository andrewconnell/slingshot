import type { UsedOnSection } from "../content/types";
import { Icon } from "./Icon";
import { Container, ThemedImage } from "./primitives";

export function UsedOn({ section }: { section: UsedOnSection }) {
  return (
    <section aria-labelledby="used-on-title" className="py-16 sm:py-20">
      <Container className="flex flex-col items-center gap-6 sm:flex-row sm:justify-center sm:gap-8">
        <h2 id="used-on-title" className="text-sm font-medium text-muted">
          {section.title ?? "Used on"}
        </h2>
        <ul className="flex flex-wrap justify-center gap-3">
          {section.sites.map((site) => (
            <li key={site.href}>
              <a
                href={site.href}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-11 items-center gap-2.5 rounded-full border border-border-subtle bg-card px-5 text-[15px] font-medium transition-colors hover:border-border-strong"
              >
                {site.logo && <ThemedImage image={site.logo} className="h-5 w-auto" />}
                {site.name}
                <Icon name="external" className="size-4 text-muted" />
              </a>
            </li>
          ))}
        </ul>
      </Container>
    </section>
  );
}
