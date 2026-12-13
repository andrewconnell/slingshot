import { z } from '@hono/zod-openapi';
import { HEALTHY_STATUS, getHealthReport, getNotFoundReport } from '../../reports/service';
import { HealthQuery, NotFoundQuery } from '../../reports/schemas';
import { appToolMeta } from '../apps/views';
import { plural, runTool, toolResult } from '../result';
import type { ToolRegistrar } from '../server';

const Limit = z.number().int().min(1).max(200).default(50);
const NotFoundInput = z.strictObject({ ...NotFoundQuery.shape, limit: Limit });
const HealthInput = z.strictObject({ ...HealthQuery.shape, limit: Limit });

// not_found_report and health_report, through the reports service.
export const registerReportTools: ToolRegistrar = (server, ctx) => {
  server.registerTool(
    'not_found_report',
    {
      description:
        'The paths that answered not found, per domain, over a range of UTC days (from, to, as 2026-12-13; default: the last 30), most hits first. Optionally narrow to one domain. Shows hits, the last day seen and its referrer host.',
      inputSchema: NotFoundInput,
      annotations: { readOnlyHint: true },
      _meta: appToolMeta('not-found'),
    },
    (args) =>
      runTool('not_found_report', async () => {
        const report = await getNotFoundReport(ctx, args);
        return toolResult(
          `${plural(report.paths.length, 'not-found path')} from ${report.from} to ${report.to}.`,
          report,
        );
      }),
  );

  server.registerTool(
    'health_report',
    {
      description:
        'Link health: counts by health status and by schedule (active, scheduled, expired), and the links whose last check found a problem, newest check first. Optionally narrow to a domain or tag.',
      inputSchema: HealthInput,
      annotations: { readOnlyHint: true },
    },
    (args) =>
      runTool('health_report', async () => {
        const report = await getHealthReport(ctx, args);
        const needing = report.byStatus
          .filter((s) => s.status !== HEALTHY_STATUS)
          .reduce((sum, s) => sum + s.links, 0);
        return toolResult(
          `${plural(needing, 'link')} ${needing === 1 ? 'needs' : 'need'} attention; ${report.unchecked} not checked yet.`,
          report,
        );
      }),
  );
};
