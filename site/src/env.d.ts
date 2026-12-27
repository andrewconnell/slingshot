/// <reference types="vite/client" />

declare module "virtual:site-content" {
  import type { SiteContent } from "./content/types";
  const content: SiteContent;
  export default content;
}
