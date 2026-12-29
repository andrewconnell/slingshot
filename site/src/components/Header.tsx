import type { Product } from "../content/types";
import { useTheme } from "../lib/theme";
import { Icon } from "./Icon";
import { ThemedImage } from "./primitives";

export interface NavItem {
  label: string;
  href: string;
  /** Opens in a new tab. */
  external?: boolean;
}

interface HeaderProps {
  product: Product;
  nav: NavItem[];
}

export function Header({ product, nav }: HeaderProps) {
  const { theme, toggle } = useTheme();
  const next = theme === "dark" ? "light" : "dark";

  return (
    <header className="sticky top-0 z-50 px-3 pt-3 sm:px-4">
      {/* Inside the banner landmark, so all content sits in a landmark. */}
      <a
        href="#main"
        className="sr-only z-[60] rounded-lg bg-card px-4 py-2 font-medium focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
      >
        Skip to content
      </a>
      <div className="mx-auto flex h-14 max-w-6xl items-center gap-2 rounded-2xl border border-border-subtle bg-surface/85 pr-2 pl-4 backdrop-blur-md supports-[not(backdrop-filter:blur(1px))]:bg-surface">
        <a href="#top" className="flex min-w-0 items-center gap-2.5 rounded-lg py-1">
          {product.logo ? (
            <ThemedImage image={product.logo} className="h-6 w-auto" />
          ) : (
            <span className="truncate text-[17px] font-semibold tracking-tight">{product.name}</span>
          )}
          {product.version && (
            <span className="hidden shrink-0 rounded-md border border-border-strong px-1.5 py-0.5 font-mono text-xs text-muted sm:inline">
              {product.version}
            </span>
          )}
        </a>

        <nav aria-label="Sections" className="ml-auto hidden md:block">
          <ul className="flex items-center gap-1">
            {nav.map((item) => (
              <li key={item.href}>
                <a
                  href={item.href}
                  {...(item.external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
                  className="inline-flex min-h-10 items-center rounded-lg px-1.5 text-sm whitespace-nowrap lg:px-3 font-medium text-muted transition-colors hover:bg-chip hover:text-content"
                >
                  {item.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <div className="ml-auto flex items-center gap-1 md:ml-2 md:border-l md:border-border-subtle md:pl-2">
          <a
            href={product.repoUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-10 items-center gap-2 rounded-lg px-2.5 text-sm font-medium text-muted transition-colors hover:bg-chip hover:text-content"
          >
            <Icon name="github" className="size-5" />
            {/* Icon only while the section links are tight for room. */}
            <span className="sr-only sm:not-sr-only md:sr-only lg:not-sr-only">GitHub</span>
          </a>
          <button
            type="button"
            onClick={toggle}
            className="inline-flex size-10 items-center justify-center rounded-lg text-muted transition-colors hover:bg-chip hover:text-content"
            aria-label={`Switch to ${next} theme`}
            title={`Switch to ${next} theme`}
          >
            {/* Both icons ship in the HTML; the `dark` class picks one before first paint. */}
            <Icon name="moon" className="size-5 dark:hidden" />
            <Icon name="sun" className="hidden size-5 dark:block" />
          </button>
        </div>
      </div>
    </header>
  );
}
