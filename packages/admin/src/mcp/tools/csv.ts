import { z } from '@hono/zod-openapi';
import { exportCsv } from '../../csv/service';
import { LINK_FILTER_SHAPE } from '../../links/schemas';
import { plural, runTool, toolResult } from '../result';
import type { ToolRegistrar } from '../server';

// csv_export, through the CSV service.
export const registerCsvTools: ToolRegistrar = (server, ctx) => {
  server.registerTool(
    'csv_export',
    {
      description:
        'Exports the links a search filter matches (at most 1000) as CSV, one row per link with a stable id column. Edit values, add rows without an id for new links, then send the whole text to csv_dry_run. Tags are separated by |; short_url, source, created_at and updated_at are read-only.',
      inputSchema: z.strictObject(LINK_FILTER_SHAPE),
      annotations: { readOnlyHint: true },
    },
    (args) =>
      runTool('csv_export', async () => {
        const { csv, rows } = await exportCsv(ctx, args);
        return toolResult(
          `Exported ${plural(rows, 'link')} as CSV. Edit it, then send the whole text to csv_dry_run.`,
          { csv, rows },
        );
      }),
  );
};
