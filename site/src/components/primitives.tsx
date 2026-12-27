import type { ReactNode } from "react";
import type { ImageAsset, Link, SectionIntro } from "../content/types";
import { Icon, type UiIconName } from "./Icon";
import { InlineText } from "./InlineText";

/** True for links that leave the page, so they get an external marker and safe rel. */
export function isExternal(href: string): boolean {
  return /^https?:\/\//.test(href);
}

export function Container({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`mx-auto w-full max-w-6xl px-4 sm:px-6 ${className}`}>{children}</div>;
}

interface ButtonLinkProps {
  link: Link;
  variant?: "primary" | "secondary";
  icon?: UiIconName | undefined;
  trailingIcon?: UiIconName;
}

/**
 * Primary buttons put the accent contrast color on the button fill: the accent
 * in the dark theme, a darker orange in the light one, so both pass WCAG AA.
 */
export function ButtonLink({ link, variant = "primary", icon, trailingIcon }: ButtonLinkProps) {
  const base =
    "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-5 text-[15px] font-semibold transition-colors";
  const styles =
    variant === "primary"
      ? "bg-button text-accent-contrast hover:bg-button-hover"
      : "border border-border-strong bg-card text-content hover:border-content/40";
  const external = isExternal(link.href);
  return (
    <a
      href={link.href}
      className={`${base} ${styles}`}
      {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
    >
      {icon && <Icon name={icon} className="size-4.5" />}
      {link.label}
      {trailingIcon && <Icon name={trailingIcon} className="size-4.5" />}
    </a>
  );
}

/** Heading on the left, intro on the right on wide screens; stacked on narrow ones. */
export function SectionHeading({ id, section }: { id: string; section: SectionIntro }) {
  return (
    <div className="grid gap-4 md:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] md:items-end md:gap-12">
      <h2 id={`${id}-title`} className="text-3xl font-semibold tracking-tight text-balance sm:text-4xl sm:leading-[1.1]">
        {section.title}
      </h2>
      {section.intro && (
        <p className="max-w-xl text-base leading-relaxed text-muted sm:text-lg">
          <InlineText text={section.intro} />
        </p>
      )}
    </div>
  );
}

/** An image with an optional dark-theme variant, switched by the `dark` class. */
export function ThemedImage({ image, className = "" }: { image: ImageAsset; className?: string }) {
  const common = { width: image.width, height: image.height, alt: image.alt, decoding: "async" as const };
  if (!image.srcDark) return <img src={image.src} className={className} {...common} />;
  return (
    <>
      <img src={image.src} className={`${className} dark:hidden`} {...common} />
      <img src={image.srcDark} className={`${className} hidden dark:block`} {...common} />
    </>
  );
}
