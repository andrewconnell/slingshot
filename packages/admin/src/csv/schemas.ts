import { z } from '@hono/zod-openapi';
import { LINK_FILTER_SHAPE } from '../links/schemas';

// The most links one export holds.
export const CSV_EXPORT_MAX_LINKS = 1000;

// GET /bulk/export: the search filters, without paging.
export const CsvExportQuery = z.object(LINK_FILTER_SHAPE).openapi('CsvExportQuery');

// The most characters a CSV dry run reads: 1 MiB of text stays under
// the MCP SDK's 4 MiB request body limit for any UTF-8 text, at most 3
// bytes a character. JSON escapes a control character as 6 bytes, so
// text made mostly of control characters can still exceed the limit.
export const CSV_MAX_CHARS = 1048576;

// The most data records one CSV dry run reads.
export const CSV_MAX_ROWS = 1000;

// The most rows of one plan that fetch OpenGraph data at confirm (new
// links and changed destinations), so a confirm stays near two minutes.
export const CSV_MAX_FETCHES = 25;

// POST /bulk/csv/dry-run: the whole CSV text.
export const CsvDryRunBody = z
  .strictObject({ csv: z.string().min(1).max(CSV_MAX_CHARS) })
  .openapi('CsvDryRunBody');

// A CSV dry run: the stored plan, the data records read, how many left
// their link unchanged, every changed field (row by row), every new
// link with its non-empty cells, and every refused row with its reason.
// A row is a spreadsheet row: the header is row 1.
export const CsvPlanSchema = z
  .object({
    planId: z.uuid(),
    digest: z.string(),
    expiresAt: z.string(),
    operation: z.object({ kind: z.literal('csv') }),
    rows: z.number().int(),
    unchanged: z.number().int(),
    changes: z.array(
      z.object({
        row: z.number().int(),
        linkId: z.string(),
        shortUrl: z.string(),
        field: z.string(),
        before: z.string().nullable(),
        after: z.string().nullable(),
      }),
    ),
    creates: z.array(
      z.object({
        row: z.number().int(),
        shortUrl: z.string().nullable(),
        fields: z.array(z.object({ field: z.string(), value: z.string() })),
      }),
    ),
    errors: z.array(
      z.object({
        row: z.number().int(),
        linkId: z.string().nullable(),
        column: z.string().nullable(),
        code: z.string(),
        message: z.string(),
      }),
    ),
  })
  .openapi('CsvPlan');

export type CsvPlan = z.output<typeof CsvPlanSchema>;
