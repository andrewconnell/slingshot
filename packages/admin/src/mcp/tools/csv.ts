import { z } from '@hono/zod-openapi';
import { CsvDryRunBody } from '../../csv/schemas';
import { dryRunCsv, exportCsv } from '../../csv/service';
import { LINK_FILTER_SHAPE } from '../../links/schemas';
import { appToolMeta } from '../apps/views';
import { plural, runTool, toolResult } from '../result';
import type { ToolRegistrar } from '../server';

// csv_export and csv_dry_run, through the CSV service. A CSV plan is
// confirmed with bulk_confirm.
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

  server.registerTool(
    'csv_dry_run',
    {
      description:
        'Validates an edited CSV from csv_export (at most 1000 rows) and plans its changes: changed fields per link, new links (rows without an id), and refused rows with their reasons. Nothing is written: confirm with bulk_confirm, the planId and the digest within 15 minutes. A link changed after the export or after this dry run is refused. A row that creates a link with an empty slug is refused as possible_duplicate when the domain already has a link with the same destination and UTM values: remove the row, or give it a slug to create another link.',
      inputSchema: CsvDryRunBody,
      annotations: { readOnlyHint: true },
      _meta: appToolMeta('bulk-diff'),
    },
    (args) =>
      runTool('csv_dry_run', async () => {
        const plan = await dryRunCsv(ctx, args);
        const links = new Set(plan.changes.map((change) => change.linkId)).size;
        return toolResult(
          `Dry run: ${plural(plan.changes.length, 'change')} on ${plural(links, 'link')}, ${plural(plan.creates.length, 'new link')}, ${plural(plan.errors.length, 'error')}, ${plan.unchanged} unchanged among ${plural(plan.rows, 'row')}. Nothing was written. To apply, call bulk_confirm with planId ${plan.planId} and digest ${plan.digest} before ${plan.expiresAt}.`,
          plan,
        );
      }),
  );
};
