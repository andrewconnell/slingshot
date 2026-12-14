import { McpServer } from '@modelcontextprotocol/server';
import { PRODUCT_VERSION } from '../discovery';
import type { ServiceContext } from '../service/context';
import { registerAppResources } from './apps/views';
import { registerAccountTools } from './tools/account';
import { registerBulkTools } from './tools/bulk';
import { registerCsvTools } from './tools/csv';
import { registerDomainTools } from './tools/domains';
import { registerEditorTools } from './tools/editor';
import { registerLinkTools } from './tools/links';
import { registerReportTools } from './tools/reports';
import { registerStatsTools } from './tools/stats';
import { registerTagTools } from './tools/tags';
import { registerTemplateTools } from './tools/templates';
import { registerTokenTools } from './tools/tokens';

// Registers one module's tools on a server, bound to the caller's
// service context.
export type ToolRegistrar = (server: McpServer, ctx: ServiceContext) => void;

// Every module's registrar, in order. Tasks that add tools append
// theirs before registerAppResources, which serves the MCP Apps views.
export const MCP_REGISTRARS: readonly ToolRegistrar[] = [
  registerAccountTools,
  registerLinkTools,
  registerTagTools,
  registerTemplateTools,
  registerDomainTools,
  registerTokenTools,
  registerStatsTools,
  registerReportTools,
  registerBulkTools,
  registerCsvTools,
  registerEditorTools,
  registerAppResources,
];

export const SERVER_INSTRUCTIONS =
  'Slingshot manages shortlinks. Links are addressed by id; use search_links or get_link with a shortUrl to find one. Slugs are case-sensitive. For changes to many links, call bulk_dry_run, show the result, then call bulk_confirm with its planId and digest. To edit many links in a spreadsheet, call csv_export, edit the CSV, call csv_dry_run with the whole text, show the result, then call bulk_confirm.';

// A fresh server for one request, with every registrar's tools.
export function createSlingshotServer(
  ctx: ServiceContext,
  registrars: readonly ToolRegistrar[] = MCP_REGISTRARS,
): McpServer {
  const server = new McpServer(
    { name: 'slingshot', title: 'Slingshot', version: PRODUCT_VERSION },
    { instructions: SERVER_INSTRUCTIONS },
  );
  for (const register of registrars) {
    register(server, ctx);
  }
  return server;
}
