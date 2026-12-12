import { z } from '@hono/zod-openapi';
import { findAccountLink, linkNotFound } from '../links/read';
import type { ServiceContext } from '../service/context';
import { rethrowAs } from '../service/d1-errors';
import { ApiFailure } from '../service/errors';
import { CONTROL } from '../service/schemas';

// With the u flag a whole pair is one code point, so only an unpaired
// surrogate matches.
const LONE_SURROGATE = /\p{Cs}/u;

// The click_breakdown.dimension CHECK values.
export const BREAKDOWN_DIMENSIONS = [
  'country',
  'referrer_host',
  'browser',
  'os',
  'device_class',
] as const;

const Day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    // an impossible month makes an invalid Date, which cannot be printed
    (v) =>
      !Number.isNaN(Date.parse(v + 'T00:00:00.000Z')) &&
      new Date(v + 'T00:00:00.000Z').toISOString().slice(0, 10) === v,
    'must be a real date such as 2024-01-31',
  );

const Count = z.number().int().min(0).max(2147483647);

export const HistoryBody = z
  .strictObject({
    source: z.literal('shortio'),
    // absent leaves the stored daily rows alone; [] clears them
    daily: z
      .array(z.strictObject({ date: Day, clicks: Count }))
      .max(10000)
      .optional()
      .openapi({
        description:
          "Replaces the link's short.io daily counts. Leave it out to keep them; an empty array removes them.",
      }),
    breakdowns: z
      .array(
        z.strictObject({
          dimension: z.enum(BREAKDOWN_DIMENSIONS),
          // no control characters (as in tag names) and no lone
          // surrogates: their JSON escapes would grow the batch's
          // string past D1's limit
          value: z
            .string()
            .trim()
            .min(1)
            .max(200)
            .refine((v) => !CONTROL.test(v), {
              message: 'must not contain control characters',
            })
            .refine((v) => !LONE_SURROGATE.test(v), {
              message: 'must not contain a lone surrogate',
            }),
          clicks: Count,
        }),
      )
      .max(2000),
  })
  .superRefine((body, refinement) => {
    const daily = body.daily ?? [];
    if (new Set(daily.map((d) => d.date)).size !== daily.length) {
      refinement.addIssue({ code: 'custom', message: 'Each date may appear once.' });
    }
    const pairs = body.breakdowns.map((b) => `${b.dimension}\u0000${b.value}`);
    if (new Set(pairs).size !== pairs.length) {
      refinement.addIssue({
        code: 'custom',
        message: 'Each dimension and value may appear once.',
      });
    }
  });

export type HistoryInput = z.infer<typeof HistoryBody>;

export const HistoryResultSchema = z
  .object({
    linkId: z.string(),
    days: z
      .number()
      .int()
      .openapi({ description: 'Daily rows written; 0 when daily was left out.' }),
    clicks: z
      .number()
      .int()
      .openapi({ description: 'Clicks in the daily rows written; 0 when daily was left out.' }),
    breakdowns: z.number().int(),
  })
  .openapi('HistoryImport');

export type HistoryResult = z.infer<typeof HistoryResultSchema>;

// Replaces a link's short.io click history: the daily counts and the
// whole-period breakdowns, in one batch. Without a daily key the daily
// rows stay as they are, so a breakdowns-only import can never wipe
// them. Edge rows are never touched. This module is the only writer of
// source = 'shortio' rows in click_daily and click_breakdown.
export async function importLinkHistory(
  ctx: ServiceContext,
  linkId: string,
  input: HistoryInput,
): Promise<HistoryResult> {
  const row = await findAccountLink(ctx, linkId);
  if (row === null) {
    throw linkNotFound();
  }
  if (row.source !== 'shortio-import') {
    throw new ApiFailure(
      409,
      'not_imported',
      'Only links imported from short.io take short.io history.',
    );
  }
  const db = ctx.env.DB;
  const daily = input.daily ?? [];
  const breakdowns = JSON.stringify(input.breakdowns);
  const dailyStatements =
    input.daily === undefined
      ? []
      : [
          db
            .prepare("DELETE FROM click_daily WHERE link_id = ?1 AND source = 'shortio'")
            .bind(linkId),
          db
            .prepare(
              `INSERT INTO click_daily (link_id, date, source, clicks)
               SELECT ?1, json_extract(value, '$.date'), 'shortio',
                      json_extract(value, '$.clicks')
               FROM json_each(?2)`,
            )
            .bind(linkId, JSON.stringify(daily)),
        ];
  try {
    await db.batch([
      ...dailyStatements,
      db
        .prepare(
          `DELETE FROM click_breakdown
           WHERE link_id = ?1 AND period = 'all' AND source = 'shortio'`,
        )
        .bind(linkId),
      db
        .prepare(
          `INSERT INTO click_breakdown
             (link_id, period, dimension, value, source, clicks)
           SELECT ?1, 'all', json_extract(value, '$.dimension'),
                  json_extract(value, '$.value'), 'shortio',
                  json_extract(value, '$.clicks')
           FROM json_each(?2)`,
        )
        .bind(linkId, breakdowns),
    ]);
  } catch (err) {
    // the link was deleted after the lookup; D1 rolled the batch back
    rethrowAs(err, [{ kind: 'FOREIGN KEY', failure: linkNotFound }]);
  }
  return {
    linkId,
    days: daily.length,
    clicks: daily.reduce((sum, d) => sum + d.clicks, 0),
    breakdowns: input.breakdowns.length,
  };
}
