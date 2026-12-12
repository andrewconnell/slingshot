// Where the admin Worker serves its API and MCP descriptions. These
// paths are the contract between the admin Worker and the api-catalog
// both Workers answer.
export const ADMIN_PATHS = {
  api: '/api',
  openapi: '/openapi.json',
  mcp: '/mcp',
  mcpServerCard: '/.well-known/mcp/server-card.json',
} as const;

// RFC 9727 media type for the api-catalog document
export const API_CATALOG_CONTENT_TYPE =
  'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"';

const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

// True only for a lowercase ASCII DNS name with at least two labels.
export function isHostname(value: string): boolean {
  if (value.length > 253) return false;
  const labels = value.split('.');
  return labels.length >= 2 && labels.every((label) => LABEL.test(label));
}

// The RFC 9727 api-catalog document for the admin host.
export function apiCatalog(adminHostname: string): {
  linkset: Array<{
    anchor: string;
    'service-desc': Array<{ href: string; type: string }>;
  }>;
} {
  const origin = `https://${adminHostname}`;
  return {
    linkset: [
      {
        anchor: `${origin}${ADMIN_PATHS.api}`,
        'service-desc': [
          {
            href: `${origin}${ADMIN_PATHS.openapi}`,
            type: 'application/vnd.oai.openapi+json',
          },
        ],
      },
      {
        anchor: `${origin}${ADMIN_PATHS.mcp}`,
        'service-desc': [
          {
            href: `${origin}${ADMIN_PATHS.mcpServerCard}`,
            type: 'application/json',
          },
        ],
      },
    ],
  };
}
