// The z of @hono/zod-openapi (it adds .openapi()), so there is one zod
// copy in the bundle.
import { z } from '@hono/zod-openapi';
import { LinkFilter } from '../links/schemas';
import { IsoDateTime, TagName } from '../service/schemas';

// A plan covers at most this many links, so its confirm fits in one
// invocation's D1 and KV limits.
export const BULK_MAX_LINKS = 100;

// A plan can be confirmed for 15 minutes after its dry run.
export const BULK_PLAN_TTL_MS = 900000;

// One change applied to every link a filter matches.
export const BulkOperation = z
  .discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('addTag'), tag: TagName }),
    z.strictObject({ kind: z.literal('removeTag'), tag: TagName }),
    z.strictObject({ kind: z.literal('moveDomain'), domain: z.string().min(1).max(253) }),
    z.strictObject({ kind: z.literal('setExpiry'), expiresAt: IsoDateTime.nullable() }),
  ])
  .openapi('BulkOperation');

export type BulkOperationInput = z.output<typeof BulkOperation>;

// POST /bulk/dry-run: the search filters (at least one) and the
// operation.
export const BulkDryRunBody = z
  .strictObject({ filter: LinkFilter, operation: BulkOperation })
  .openapi('BulkDryRunBody');

export type BulkDryRunInput = z.output<typeof BulkDryRunBody>;

const FieldValue = z.union([z.string(), z.array(z.string()), z.null()]);

export const BulkPlanSchema = z
  .object({
    planId: z.uuid(),
    digest: z.string(),
    expiresAt: z.string(),
    operation: BulkOperation,
    filter: LinkFilter,
    matched: z.number().int(),
    unchanged: z.number().int(),
    changes: z.array(
      z.object({
        linkId: z.string(),
        shortUrl: z.string(),
        field: z.enum(['tags', 'domain', 'expiresAt']),
        before: FieldValue,
        after: FieldValue,
      }),
    ),
    errors: z.array(
      z.object({
        linkId: z.string(),
        shortUrl: z.string(),
        code: z.string(),
        message: z.string(),
      }),
    ),
  })
  .openapi('BulkPlan');

export type BulkPlan = z.output<typeof BulkPlanSchema>;

// One change a plan will make: the link, the updated_at the dry run
// saw, and the updateLink input that makes the change.
export type PlanItem = {
  id: string;
  updatedAt: string;
  shortUrl: string;
  input: { tags: string[] } | { domain: string } | { expiresAt: string | null };
};

// POST /bulk/{planId}/apply: the digest the dry run returned.
export const BulkApplyBody = z
  .strictObject({ digest: z.string().regex(/^[0-9a-f]{64}$/) })
  .openapi('BulkApplyBody');

// What a confirm did: the changes applied and the ones refused, each in
// plan order, with the short URL the dry run showed.
export const BulkResultSchema = z
  .object({
    planId: z.uuid(),
    applied: z.array(z.object({ linkId: z.string(), shortUrl: z.string() })),
    refused: z.array(
      z.object({
        linkId: z.string(),
        shortUrl: z.string(),
        code: z.string(),
        message: z.string(),
      }),
    ),
  })
  .openapi('BulkResult');

export type BulkResult = z.output<typeof BulkResultSchema>;
