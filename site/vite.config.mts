import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { analyticsEnv, loadSite } from "./src/content/load.ts";
import { agentLinks, renderHead } from "./src/generate/head.ts";
import { MARKERS } from "./src/generate/page.ts";

const root = import.meta.dirname;
// The `includesFrom` document of the last good load, outside content/.
let includesFile: string | undefined;
const load = () => {
  const data = loadSite({ root, version: process.env.SITE_VERSION || undefined, analytics: analyticsEnv(process.env) });
  includesFile = data.includesFile;
  return data;
};
const VIRTUAL_ID = "virtual:site-content";
const RESOLVED_ID = `\0${VIRTUAL_ID}`;

/**
 * Serves the page content to the app as `virtual:site-content`, built from
 * content/ by the typed loader, so the browser never parses YAML. Also
 * serves content/images/ at /images/ in dev and copies it into the build.
 * SITE_VERSION overrides the version (the visual tests pin it, so a
 * release does not change every screenshot). SITE_ANALYTICS=on turns
 * analytics on (docs/site.md).
 * SITE_DIST builds the client somewhere other than dist/, for the
 * analytics test build.
 */
function siteContent(): Plugin {
  const imagesDir = join(root, "content", "images");
  return {
    name: "site-content",
    resolveId: (id) => (id === VIRTUAL_ID ? RESOLVED_ID : undefined),
    load(id) {
      if (id !== RESOLVED_ID) return undefined;
      const { content } = load();
      if (includesFile) this.addWatchFile(includesFile);
      return `export default ${JSON.stringify(content)};`;
    },
    configureServer(server) {
      server.watcher.add(join(root, "content"));
      server.watcher.on("change", (file) => {
        if (!file.startsWith(join(root, "content")) && file !== includesFile) return;
        const mod = server.moduleGraph.getModuleById(RESOLVED_ID);
        if (mod) server.moduleGraph.invalidateModule(mod);
        server.ws.send({ type: "full-reload" });
      });
      server.middlewares.use("/images", (req, res, next) => {
        const name = decodeURIComponent((req.url ?? "").split("?")[0] ?? "").replace(/^\/+/, "");
        if (!/^[\w.-]+$/.test(name) || !readdirSync(imagesDir).includes(name)) return next();
        res.setHeader("Content-Type", name.endsWith(".svg") ? "image/svg+xml" : "image/png");
        res.end(readFileSync(join(imagesDir, name)));
      });
    },
    // The build fills the head in tools/prerender.mts; the dev server
    // fills it here, so dev shows the same title and tags.
    transformIndexHtml: {
      order: "pre",
      handler(html, ctx) {
        if (!ctx.server) return html;
        const data = load();
        return html.replace(MARKERS.head, renderHead(data)).replace(MARKERS.body, agentLinks(data));
      },
    },
    generateBundle(options) {
      if (options.dir?.includes(join(".build", "ssr"))) return; // the SSR build needs no images
      for (const name of readdirSync(imagesDir)) {
        if (name.startsWith(".")) continue;
        this.emitFile({ type: "asset", fileName: `images/${name}`, source: readFileSync(join(imagesDir, name)) });
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), siteContent()],
  build: {
    outDir: process.env.SITE_DIST || "dist",
    emptyOutDir: true,
    assetsInlineLimit: 0,
  },
});
