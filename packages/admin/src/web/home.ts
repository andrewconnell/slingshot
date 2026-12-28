import { ADMIN_PATHS, AI_CATALOG_PATHS } from '@andrewconnell/slingshot-core';
import { escapeHtml } from './html';

// The admin host's front door for agents and scanners that start at
// `/`: what the host is and where its discovery documents are. Every
// URL is built from the configured origin; nothing here is per person.

export const DOCS_URL = 'https://github.com/andrewconnell/slingshot#readme';
const API_CATALOG_PATH = '/.well-known/api-catalog';
const OAUTH_METADATA_PATH = '/.well-known/oauth-protected-resource';

interface Entry {
  label: string;
  url: string;
  about: string;
}

function entries(origin: string): Entry[] {
  return [
    {
      label: 'MCP server',
      url: `${origin}${ADMIN_PATHS.mcp}`,
      about: 'Streamable HTTP. Sign-in with OAuth, limited to identities on the instance allow-list.',
    },
    {
      label: 'MCP server card',
      url: `${origin}${ADMIN_PATHS.mcpServerCard}`,
      about: 'The MCP endpoint, transport and sign-in requirements.',
    },
    {
      label: 'OpenAPI description of the REST API',
      url: `${origin}${ADMIN_PATHS.openapi}`,
      about: `The REST API under ${ADMIN_PATHS.api}, with the same sign-in.`,
    },
    {
      label: 'API catalog (RFC 9727)',
      url: `${origin}${API_CATALOG_PATH}`,
      about: 'Links to the REST API and its description.',
    },
    {
      label: 'AI catalog',
      url: `${origin}${AI_CATALOG_PATHS[0]}`,
      about: 'The MCP server and the REST API as catalog entries.',
    },
    {
      label: 'OAuth protected resource metadata',
      url: `${origin}${OAUTH_METADATA_PATH}`,
      about: 'Where clients find the authorization server.',
    },
  ];
}

const SUMMARY =
  'Slingshot is a self-hosted shortlink service on Cloudflare. This host serves its MCP server and REST API, for managing shortlinks, their destinations and their click statistics.';

// RFC 8288 Link header for `/`.
export function homeLinks(origin: string): string {
  return [
    `<${origin}${API_CATALOG_PATH}>; rel="api-catalog"`,
    `<${origin}${ADMIN_PATHS.openapi}>; rel="service-desc"; type="application/json"`,
    `<${DOCS_URL}>; rel="service-doc"; type="text/html"`,
    `<${origin}${ADMIN_PATHS.mcpServerCard}>; rel="describedby"; type="application/json"`,
  ].join(', ');
}

// Site identity. `<` is escaped so no value can close the script element.
function jsonLd(origin: string, version: string): string {
  const doc = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebSite',
        '@id': `${origin}/#website`,
        url: `${origin}/`,
        name: 'Slingshot',
        description: SUMMARY,
        about: { '@id': `${origin}/#software` },
      },
      {
        '@type': 'SoftwareApplication',
        '@id': `${origin}/#software`,
        name: 'Slingshot',
        applicationCategory: 'DeveloperApplication',
        operatingSystem: 'Cloudflare Workers',
        softwareVersion: version,
        license: 'https://opensource.org/licenses/MIT',
        url: DOCS_URL,
      },
    ],
  };
  return JSON.stringify(doc).replace(/</g, '\\u003c');
}

const STYLE = `body{font-family:system-ui,sans-serif;max-width:40rem;margin:3rem auto;padding:0 1rem;line-height:1.5}
dt{font-weight:600;margin-top:.75rem}dd{margin:0}code{font-size:.95em}`;

export function homeHtml(origin: string, version: string): string {
  const host = escapeHtml(new URL(origin).host);
  const items = entries(origin)
    .map(
      (e) =>
        `<dt><a href="${escapeHtml(e.url)}">${escapeHtml(e.label)}</a></dt>\n<dd>${escapeHtml(e.about)}</dd>`,
    )
    .join('\n');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Slingshot on ${host}</title>
<meta name="description" content="${escapeHtml(SUMMARY)}">
<link rel="api-catalog" href="${escapeHtml(`${origin}${API_CATALOG_PATH}`)}">
<link rel="service-desc" href="${escapeHtml(`${origin}${ADMIN_PATHS.openapi}`)}">
<link rel="alternate" type="text/markdown" href="${escapeHtml(`${origin}/llms.txt`)}">
<style>${STYLE}</style>
<script type="application/ld+json">${jsonLd(origin, version)}</script>
</head>
<body>
<header>
<h1>Slingshot</h1>
<p>${escapeHtml(SUMMARY)}</p>
</header>
<main>
<h2>For agents and MCP clients</h2>
<p>Add <code>${escapeHtml(`${origin}${ADMIN_PATHS.mcp}`)}</code> to your MCP client as a streamable HTTP server, then sign in. There is nothing to manage here without signing in.</p>
<dl>
${items}
</dl>
<p>A summary for language models is in <a href="${escapeHtml(`${origin}/llms.txt`)}">llms.txt</a>.</p>
</main>
<footer>
<p>Slingshot ${escapeHtml(version)}. <a href="${DOCS_URL}">Slingshot documentation and source code</a>.</p>
</footer>
</body>
</html>
`;
}

function markdownList(list: Entry[]): string {
  return list
    .map((e) => `- [${e.label}](${e.url}): ${e.about}`)
    .join('\n');
}

export function homeMarkdown(origin: string, version: string): string {
  return `# Slingshot

${SUMMARY}

## For agents and MCP clients

Add \`${origin}${ADMIN_PATHS.mcp}\` to your MCP client as a streamable HTTP server, then sign in. There is nothing to manage here without signing in.

${markdownList(entries(origin))}

Slingshot ${version}. [Slingshot documentation and source code](${DOCS_URL}).
`;
}

export function llmsTxt(origin: string, version: string): string {
  return `# Slingshot

> ${SUMMARY} Version ${version}.

The MCP server is at \`${origin}${ADMIN_PATHS.mcp}\` (streamable HTTP). Every tool and endpoint needs OAuth sign-in, and only identities on the instance's allow-list get in.

## Interfaces

${markdownList(entries(origin).filter((e) => e.url !== `${origin}${ADMIN_PATHS.mcp}`))}

## Optional

- [Slingshot documentation and source code](${DOCS_URL}): setup, the CLI and the design records.
`;
}

export function robotsTxt(origin: string): string {
  return `User-agent: *
Allow: /
Disallow: ${ADMIN_PATHS.api}/
Disallow: /authorize
Disallow: /oauth/

Sitemap: ${origin}/sitemap.xml
`;
}

// The public pages, per the sitemaps.org protocol. The origin is a
// checked hostname, so it needs no XML escaping.
export function sitemapXml(origin: string): string {
  const urls = [`${origin}/`, `${origin}/llms.txt`]
    .map((loc) => `  <url><loc>${loc}</loc></url>`)
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>
`;
}

// True when the Accept header ranks text/markdown above text/html and
// any wildcard. Equal weights go to HTML, so browsers keep the page.
export function prefersMarkdown(accept: string | undefined): boolean {
  if (!accept) return false;
  let markdown = -1;
  let other = -1;
  for (const range of accept.split(',')) {
    const [type, ...params] = range.split(';').map((s) => s.trim().toLowerCase());
    if (!type) continue;
    const qParam = params.find((p) => p.startsWith('q='));
    const q = qParam === undefined ? 1 : Number(qParam.slice(2));
    if (!Number.isFinite(q)) continue;
    if (type === 'text/markdown') markdown = Math.max(markdown, q);
    else if (type === 'text/html' || type === 'text/*' || type === '*/*') other = Math.max(other, q);
  }
  return markdown > 0 && markdown > other;
}
