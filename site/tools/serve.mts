// A small static server for dist/, used by `npm run preview` and by the
// Playwright suite (a fresh one per run). Node only, no dependencies, so
// it runs the same natively and in the Playwright container.
//
//   node tools/serve.mts [--port 4173] [--dir dist]
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize, resolve, sep } from "node:path";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".json": "application/json",
};

export function contentType(path: string): string {
  return TYPES[extname(path).toLowerCase()] ?? "application/octet-stream";
}

/** Maps a request path to a file under root, or null when it escapes root. */
export function resolvePath(root: string, url: string): string | null {
  const pathname = decodeURIComponent(new URL(url, "http://x").pathname);
  const file = normalize(join(root, pathname.endsWith("/") ? `${pathname}index.html` : pathname));
  return file === root || file.startsWith(root + sep) ? file : null;
}

function main(): void {
  const args = process.argv.slice(2);
  const opt = (name: string, fallback: string) => {
    const at = args.indexOf(`--${name}`);
    return at === -1 ? fallback : (args[at + 1] ?? fallback);
  };
  const root = resolve(import.meta.dirname, "..", opt("dir", "dist"));
  const port = Number(opt("port", "4173"));
  if (!existsSync(join(root, "index.html"))) {
    console.error(`serve: ${root}/index.html is missing; run npm run build first`);
    process.exit(1);
  }
  createServer((req, res) => {
    const file = resolvePath(root, req.url ?? "/");
    if (!file || !existsSync(file) || !statSync(file).isFile()) {
      res.writeHead(404, { "Content-Type": "text/plain" }).end("Not found");
      return;
    }
    res.writeHead(200, { "Content-Type": contentType(file), "Cache-Control": "no-store" });
    createReadStream(file).pipe(res);
  }).listen(port, "127.0.0.1", () => console.log(`serving ${root} at http://127.0.0.1:${port}/`));
}

if (import.meta.main) main();
