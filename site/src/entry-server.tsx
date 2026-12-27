import { StrictMode } from "react";
import { renderToString } from "react-dom/server";
import { App } from "./App";
import type { SiteContent } from "./content/types";

/** Renders the page to HTML at build time (tools/prerender.mts); main.tsx hydrates it. */
export function render(content: SiteContent): string {
  return renderToString(
    <StrictMode>
      <App content={content} />
    </StrictMode>,
  );
}
