import type { Footer as FooterContent, Product } from "../content/types";
import { InlineText } from "./InlineText";
import { Container } from "./primitives";

const linkClass =
  "rounded-sm text-content underline decoration-border-strong decoration-1 underline-offset-4 transition-colors hover:decoration-accent";

export function Footer({ product, footer, privacyNote }: { product: Product; footer: FooterContent; privacyNote?: string | undefined }) {
  const [note = "", links] = privacyNote?.split("\n") ?? [];
  return (
    <footer className="border-t border-border-subtle bg-surface">
      <Container className="flex flex-col gap-8 py-12 md:flex-row md:items-start md:justify-between">
        <div className="space-y-2 text-sm text-muted">
          <p className="text-base font-semibold text-content">{product.name}</p>
          <p>
            Built by{" "}
            <a href={footer.author.href} target="_blank" rel="noopener noreferrer" className={linkClass}>
              {footer.author.label}
            </a>
            .
          </p>
          <p>
            Released under the{" "}
            {footer.licenseUrl ? (
              <a href={footer.licenseUrl} target="_blank" rel="noopener noreferrer" className={linkClass}>
                {footer.license} license
              </a>
            ) : (
              `${footer.license} license`
            )}
            .
          </p>
          {/* only when analytics run, so the note never claims what a build does not do */}
          {privacyNote && (
            <p className="max-w-sm pt-2 text-xs leading-relaxed [&_a]:text-content [&_a]:underline [&_a]:decoration-border-strong [&_a]:underline-offset-4">
              <InlineText text={note} />
              {links && (
                <span className="mt-2 block">
                  <InlineText text={links} />
                </span>
              )}
            </p>
          )}
        </div>

        <nav aria-label="Project links">
          <ul className="grid gap-x-10 gap-y-3 text-sm text-muted sm:grid-cols-[auto_auto] [&_a]:text-content [&_a]:decoration-border-strong [&_a]:decoration-1 [&_a:hover]:decoration-accent">
            {footer.links.map((item) => (
              <li key={item} className="leading-relaxed">
                <InlineText text={item} />
              </li>
            ))}
          </ul>
        </nav>
      </Container>
    </footer>
  );
}
