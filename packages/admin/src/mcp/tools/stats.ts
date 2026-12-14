import { z } from '@hono/zod-openapi';
import { StatsQuery, TopLinksQuery } from '../../stats/schemas';
import { getStats, getTopLinks } from '../../stats/service';
import { appToolMeta } from '../apps/views';
import { plural, runTool, toolResult } from '../result';
import type { ToolRegistrar } from '../server';

const GetStatsInput = z.strictObject(StatsQuery.shape);

const TopLinksInput = z.strictObject({
  ...TopLinksQuery.shape,
  limit: z.number().int().min(1).max(100).default(10),
});

// get_stats and top_links, through the stats service.
export const registerStatsTools: ToolRegistrar = (server, ctx) => {
  server.registerTool(
    'get_stats',
    {
      description:
        'Click statistics for one link (by id), one tag or one domain: totals, daily counts split by edge and short.io, and the top 20 countries, referrer hosts, browsers, operating systems and device classes. The range is inclusive UTC days (from, to, as 2026-12-13) and defaults to the last 30 days. Imported short.io whole-period breakdowns come back separately.',
      inputSchema: GetStatsInput,
      annotations: { readOnlyHint: true },
      _meta: appToolMeta('stats'),
    },
    (args) =>
      runTool('get_stats', async () => {
        const stats = await getStats(ctx, args);
        const { clicks, edge, shortio } = stats.totals;
        const summary = [
          `${plural(clicks, 'click')} from ${stats.from} to ${stats.to} (edge ${edge}, short.io ${shortio}).`,
          ...stats.cutovers.map((c) => `Cutover from short.io: ${c.domain} on ${c.date}.`),
        ];
        return toolResult(summary.join(' '), stats);
      }),
  );

  server.registerTool(
    'top_links',
    {
      description:
        'The links with the most clicks in a range of UTC days (default: the last 30), most first. Optionally narrow to a domain or tag. Links with no clicks are left out.',
      inputSchema: TopLinksInput,
      annotations: { readOnlyHint: true },
    },
    (args) =>
      runTool('top_links', async () => {
        const top = await getTopLinks(ctx, args);
        return toolResult(
          `Top ${plural(top.links.length, 'link')} from ${top.from} to ${top.to}.`,
          top,
        );
      }),
  );
};
