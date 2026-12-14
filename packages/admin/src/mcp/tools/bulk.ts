import { z } from '@hono/zod-openapi';
import { BulkApplyBody, BulkDryRunBody } from '../../bulk/schemas';
import { applyBulk, dryRunBulk } from '../../bulk/service';
import { appToolMeta } from '../apps/views';
import { plural, runTool, toolResult } from '../result';
import type { ToolRegistrar } from '../server';

const BulkConfirmInput = z.strictObject({ planId: z.uuid(), ...BulkApplyBody.shape });

// bulk_dry_run and bulk_confirm, through the bulk service.
export const registerBulkTools: ToolRegistrar = (server, ctx) => {
  server.registerTool(
    'bulk_dry_run',
    {
      description:
        'Plans one change (addTag, removeTag, moveDomain or setExpiry) to every link a filter matches (at least one filter, at most 100 links) and lists each change, unchanged link and refusal. Nothing is written: confirm the plan with bulk_confirm, its planId and digest within 15 minutes.',
      inputSchema: BulkDryRunBody,
      annotations: { readOnlyHint: true },
      _meta: appToolMeta('bulk-diff'),
    },
    (args) =>
      runTool('bulk_dry_run', async () => {
        const plan = await dryRunBulk(ctx, args);
        return toolResult(
          `Dry run: ${plural(plan.changes.length, 'change')}, ${plan.unchanged} unchanged, ${plural(plan.errors.length, 'error')} among ${plural(plan.matched, 'matched link')}. Nothing was written. To apply, call bulk_confirm with planId ${plan.planId} and digest ${plan.digest} before ${plan.expiresAt}.`,
          plan,
        );
      }),
  );

  server.registerTool(
    'bulk_confirm',
    {
      description:
        'Applies a bulk_dry_run or csv_dry_run plan, named by its planId and digest, once and before it expires. A link changed or deleted since the dry run is refused and left as it is; the rest apply. Returns the applied and refused links. After a confirm that failed or was cut off, some changes may have been applied: run the dry run again, and remove CSV rows that create a link with an empty slug before you confirm a new plan, because nothing stops a second create.',
      inputSchema: BulkConfirmInput,
      annotations: { readOnlyHint: false, destructiveHint: true },
      _meta: appToolMeta('bulk-diff'),
    },
    (args) =>
      runTool('bulk_confirm', async () => {
        const result = await applyBulk(ctx, args.planId, args.digest);
        const applied = result.applied.length;
        const refused = result.refused.length;
        return toolResult(
          `Applied ${applied} of ${plural(applied + refused, 'change')}; ${refused} refused.`,
          result,
        );
      }),
  );
};
