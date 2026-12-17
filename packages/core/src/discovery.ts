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

// Paths where both Workers serve the AI Catalog. Index 0 is the
// canonical path the `_catalog` DNS record names.
export const AI_CATALOG_PATHS = ['/.well-known/ai-catalog.json', '/.well-known/ard.json'] as const;

export const AI_CATALOG_SPEC_VERSION = '0.9';

export interface AiCatalogEntry {
  identifier: string;
  displayName: string;
  description: string;
  type: string;
  url: string;
  representativeQueries: string[];
}

export interface AiCatalog {
  specVersion: string;
  host: { displayName: string; identifier: string; documentationUrl: string };
  entries: AiCatalogEntry[];
}

// The AI Catalog document for the admin host: the MCP server card and
// the OpenAPI description.
export function aiCatalog(adminHostname: string): AiCatalog {
  const origin = `https://${adminHostname}`;
  return {
    specVersion: AI_CATALOG_SPEC_VERSION,
    host: {
      displayName: 'Slingshot',
      identifier: adminHostname,
      documentationUrl: 'https://github.com/andrewconnell/slingshot#readme',
    },
    entries: [
      {
        identifier: `urn:air:${adminHostname}:slingshot:mcp`,
        displayName: 'Slingshot MCP server',
        description:
          'Create, edit, search and report on shortlinks. Sign-in is limited to identities on the instance allow-list.',
        type: 'application/mcp-server-card+json',
        url: `${origin}${ADMIN_PATHS.mcpServerCard}`,
        representativeQueries: [
          'Create a shortlink for this URL',
          'How many clicks did this shortlink get last month?',
          'Change the destination of a shortlink',
        ],
      },
      {
        identifier: `urn:air:${adminHostname}:slingshot:api`,
        displayName: 'Slingshot REST API',
        description: 'OpenAPI 3.1 description of the Slingshot admin REST API.',
        type: 'application/vnd.oai.openapi+json',
        url: `${origin}${ADMIN_PATHS.openapi}`,
        representativeQueries: [
          'Where is the OpenAPI description of this shortlink service?',
          'Which REST endpoints manage shortlinks?',
          'How do I call the shortlink API with a token?',
        ],
      },
    ],
  };
}

// A DNS-AID record. `target` has no trailing dot.
export type AgentRecord =
  | { type: 'SVCB'; name: string; priority: number; target: string; value: string }
  | { type: 'TXT'; name: string; text: string };

export const AGENT_SVCB_VALUE = 'alpn="h2,h3" port=443';

// The DNS-AID record set for a shortlink hostname: `_index` and `_mcp`
// point at the admin host, `_catalog` names the hostname's own catalog.
export function agentRecords(hostname: string, adminHostname: string): AgentRecord[] {
  const svcb = (label: string): AgentRecord => ({
    type: 'SVCB',
    name: `${label}._agents.${hostname}`,
    priority: 1,
    target: adminHostname,
    value: AGENT_SVCB_VALUE,
  });
  return [
    svcb('_index'),
    svcb('_mcp'),
    {
      type: 'TXT',
      name: `_catalog._agents.${hostname}`,
      text: `url=https://${hostname}${AI_CATALOG_PATHS[0]}`,
    },
  ];
}

// The record's content as Cloudflare stores it: SVCB `1 <target>. <value>`,
// TXT unquoted.
export function agentRecordValue(record: AgentRecord): string {
  return record.type === 'SVCB'
    ? `${record.priority} ${record.target}. ${record.value}`
    : record.text;
}
