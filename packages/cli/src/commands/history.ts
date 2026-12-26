import { Archive } from '../archive.ts';
import {
  archiveDir,
  EXIT,
  parseHostnameArg,
  parseOptions,
  plural,
  readInterval,
  UsageError,
} from '../config.ts';
import type { Deps } from '../deps.ts';
import {
  capDays,
  MAX_BREAKDOWNS,
  MAX_DAYS,
  readBreakdowns,
  readDailySeries,
  readSeriesPoints,
  readTotals,
} from '../history/transform.ts';
import { HttpError, RateLimitedError } from '../http.ts';
import { isObj } from '../json.ts';
import { shortioFromEnv } from '../shortio/client.ts';
import { slingshotFromEnv } from '../slingshot/client.ts';
import { SessionEndedError } from '../slingshot/session.ts';
import type { ApiLink } from '../slingshot/types.ts';

export interface ProbeResult {
  version: 1;
  shortioLinkId: string;
  checkedAt: string;
  totalClicks: number | null;
  humanClicks: number | null;
  seriesClicks: number | null;
  points: number;
  firstDay: string | null;
  lastDay: string | null;
  daily: boolean;
  ok: boolean;
  reason: string | null;
}

type HistoryMode = 'full' | 'breakdowns-only';

interface DoneEntry {
  linkId: string;
  days: number;
  clicks: number;
  breakdowns: number;
  at: string;
  mode: HistoryMode;
  // what the report lists for this link, kept here so a resumed run
  // reports links finished before the stop; an older entry has none
  totalClicks: number | null;
  seriesClicks: number | null;
  breakdownsDropped: number;
  daysDropped: number;
}

interface Checkpoint {
  version: 1;
  domain: string;
  done: Record<string, unknown>;
}

export interface HistoryReport {
  version: 1;
  domain: string;
  generatedAt: string;
  done: number;
  skippedDone: number;
  failed: { shortioId: string; slug: string; reason: string }[];
  totalsMismatch: {
    shortioId: string;
    totalClicks: number;
    seriesClicks: number | null;
  }[];
  breakdownsDropped: { shortioId: string; dropped: number }[];
  daysDropped: { shortioId: string; dropped: number }[];
}

const PROBE_FILE = 'history-probe.json';
const NO_CLICKS = 'Pick a link that has clicks.';

// short.io ids name archive files, so only a plain id is used as one
const PLAIN_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Checks one link's short.io statistics for a daily click series
 * before any history is imported, and records the answer in
 * `history-probe.json`, which `import-history` requires.
 */
export async function probeHistory(
  args: string[],
  deps: Deps,
): Promise<number> {
  const { values } = parseOptions(args, {
    link: { type: 'string' },
    'archive-dir': { type: 'string' },
  });
  if (values.link === undefined) {
    throw new UsageError('Pass --link <idString>.');
  }
  const id = values.link;
  if (!PLAIN_ID.test(id)) {
    throw new UsageError(`${id} is not a short.io link id.`);
  }
  const shortio = shortioFromEnv(deps);
  const archive = new Archive(archiveDir(deps, values['archive-dir']));

  const stats = await shortio.linkStats(id);
  await archive.writeJson([`probe-stats-${id}.json`], stats);
  const series = readSeriesPoints(stats);
  const { totalClicks, humanClicks } = readTotals(stats);
  const points = series.ok ? series.points : [];
  const daily = series.ok && points.length > 0;
  let reason: string | null = null;
  if (totalClicks === null || totalClicks === 0) {
    reason = NO_CLICKS;
  } else if (!series.ok) {
    reason = series.reason;
  } else if (!daily) {
    // clicks, but not a single day to put them on
    reason = 'no-series';
  }
  const result: ProbeResult = {
    version: 1,
    shortioLinkId: id,
    checkedAt: deps.now().toISOString(),
    totalClicks,
    humanClicks,
    seriesClicks: series.ok ? series.seriesClicks : null,
    points: points.length,
    firstDay: points[0]?.date ?? null,
    lastDay: points.at(-1)?.date ?? null,
    daily,
    ok: reason === null,
    reason,
  };
  const file = await archive.writeJson([PROBE_FILE], result);

  deps.out(`Daily series: ${daily ? 'yes' : 'no'}`);
  deps.out(`Points: ${result.points}`);
  if (result.firstDay !== null && result.lastDay !== null) {
    deps.out(`First day: ${result.firstDay}`);
    deps.out(`Last day: ${result.lastDay}`);
  }
  if (result.seriesClicks !== null && totalClicks !== null) {
    deps.out(
      `Series sums to ${result.seriesClicks} of ${totalClicks} total clicks.`,
    );
    if (result.seriesClicks !== totalClicks) {
      deps.out(
        "short.io counts may be partial (the Free plan details only a link's first 50,000 clicks).",
      );
    }
  }
  if (reason === NO_CLICKS) {
    deps.out(NO_CLICKS);
  } else if (reason !== null) {
    deps.out(
      'No daily series. Run import-history with --breakdowns-only and tell the owner; per-link totals stay in the archive.',
    );
  }
  deps.out(`Probe written to ${file}.`);
  return result.ok ? EXIT.ok : EXIT.problems;
}

function readCheckpoint(raw: unknown, host: string, file: string): Checkpoint {
  if (raw === null) return { version: 1, domain: host, done: {} };
  if (
    !isObj(raw) ||
    raw.version !== 1 ||
    raw.domain !== host ||
    !isObj(raw.done)
  ) {
    throw new Error(`${file} is not a history checkpoint for ${host}.`);
  }
  return { version: 1, domain: host, done: raw.done };
}

/** A count kept in a checkpoint entry; anything else reads as none. */
function storedCount(x: unknown): number | null {
  return typeof x === 'number' && Number.isSafeInteger(x) && x >= 0 ? x : null;
}

type ReportLists = Pick<
  HistoryReport,
  'totalsMismatch' | 'breakdownsDropped' | 'daysDropped'
>;

/**
 * The report's per-link lists, from every checkpoint entry of the
 * domain, so a run that was stopped and resumed reports the same as
 * one that was not.
 */
function listsFrom(done: Record<string, unknown>): ReportLists {
  const lists: ReportLists = {
    totalsMismatch: [],
    breakdownsDropped: [],
    daysDropped: [],
  };
  for (const [shortioId, entry] of Object.entries(done)) {
    if (!isObj(entry)) continue;
    // seriesClicks is null when no daily series was sent, so with
    // --breakdowns-only every total with clicks is listed
    const totalClicks = storedCount(entry.totalClicks);
    const seriesClicks = storedCount(entry.seriesClicks);
    if (totalClicks !== null && totalClicks !== (seriesClicks ?? 0)) {
      lists.totalsMismatch.push({ shortioId, totalClicks, seriesClicks });
    }
    const cutRows = storedCount(entry.breakdownsDropped) ?? 0;
    if (cutRows > 0) {
      lists.breakdownsDropped.push({ shortioId, dropped: cutRows });
    }
    const cutDays = storedCount(entry.daysDropped) ?? 0;
    if (cutDays > 0) lists.daysDropped.push({ shortioId, dropped: cutDays });
  }
  return lists;
}

/** `<code>: <message>` for an API answer, the message alone otherwise. */
function describeFailure(error: unknown): string {
  if (error instanceof HttpError && error.code !== null) {
    return `${error.code}: ${error.message}`;
  }
  // the clients, the transform and the archive only throw Errors
  return (error as Error).message;
}

/**
 * Imports the short.io click history of every imported link on a
 * domain, one link at a time, paced under short.io's statistics limit.
 * Each finished link goes into a checkpoint, so a run stopped by rate
 * limiting (exit 3) or an ended sign-in (exit 1) resumes where it
 * stopped; `--refresh` imports finished links again.
 */
export async function importHistory(
  args: string[],
  deps: Deps,
): Promise<number> {
  const { values } = parseOptions(args, {
    domain: { type: 'string' },
    'archive-dir': { type: 'string' },
    'api-url': { type: 'string' },
    'interval-ms': { type: 'string' },
    'breakdowns-only': { type: 'boolean' },
    refresh: { type: 'boolean' },
  });
  if (values.domain === undefined) {
    throw new UsageError('Pass --domain <hostname>.');
  }
  const host = parseHostnameArg(values.domain);
  const intervalMs = readInterval(values['interval-ms']);
  const breakdownsOnly = values['breakdowns-only'] === true;
  const mode: HistoryMode = breakdownsOnly ? 'breakdowns-only' : 'full';
  // the top-up before cutover: done links again, since short.io keeps
  // counting until then and the PUT replaces a link's history
  const refresh = values.refresh === true;
  const archive = new Archive(archiveDir(deps, values['archive-dir']));
  if (!breakdownsOnly) {
    const probe = await archive.readJson([PROBE_FILE]);
    if (!isObj(probe) || probe.ok !== true) {
      throw new UsageError('Run "slingshot probe-history --link <id>" first.');
    }
  }
  const slingshot = slingshotFromEnv(deps, values['api-url']);
  const shortio = shortioFromEnv(deps, intervalMs);

  const links: (ApiLink & { shortioId: string })[] = [];
  for await (const link of slingshot.listLinks(host)) {
    if (link.source === 'shortio-import' && link.shortioId !== null) {
      links.push({ ...link, shortioId: link.shortioId });
    }
  }
  if (links.length === 0) {
    deps.err(`No imported links on ${host}. Run import-links first.`);
    return EXIT.problems;
  }

  const checkpointParts = [host, 'history-checkpoint.json'];
  const checkpoint = readCheckpoint(
    await archive.readJson(checkpointParts),
    host,
    archive.path(...checkpointParts),
  );
  const report: HistoryReport = {
    version: 1,
    domain: host,
    generatedAt: deps.now().toISOString(),
    done: 0,
    skippedDone: 0,
    failed: [],
    totalsMismatch: [],
    breakdownsDropped: [],
    daysDropped: [],
  };
  const reportParts = [host, 'history-report.json'];
  let keptDaily = 0;
  const writeReport = (): Promise<string> => {
    Object.assign(report, listsFrom(checkpoint.done));
    return archive.writeJson(reportParts, report);
  };

  for (const [index, link] of links.entries()) {
    const { shortioId, slug } = link;
    const previous = Object.hasOwn(checkpoint.done, shortioId)
      ? checkpoint.done[shortioId]
      : undefined;
    // a link imported again since has a new id and needs its history;
    // a full run redoes a breakdowns-only entry (the PUT replaces it),
    // and an entry without a mode, from an older checkpoint, was full
    const entry =
      isObj(previous) && previous.linkId === link.id ? previous : null;
    const full = entry !== null && entry.mode !== 'breakdowns-only';
    // a breakdowns-only refresh skips a link whose daily series was
    // imported, so its checkpoint entry and report line stay full
    let skip: boolean;
    if (breakdownsOnly) skip = refresh ? full : entry !== null;
    else skip = !refresh && full;
    if (skip) {
      report.skippedDone += 1;
      if (breakdownsOnly && refresh) keptDaily += 1;
      continue;
    }
    const step = `[${index + 1}/${links.length}] ${slug}`;
    try {
      if (!PLAIN_ID.test(shortioId)) {
        throw new Error('the short.io id is not a plain id');
      }
      const stats = await shortio.linkStats(shortioId);
      await archive.writeJson([host, 'stats', `${shortioId}.json`], stats);
      const series = readDailySeries(stats);
      if (!series.ok && !breakdownsOnly) {
        throw new Error(series.reason);
      }
      const days =
        series.ok && !breakdownsOnly
          ? capDays(series.daily)
          : { daily: [], dropped: 0 };
      const breakdowns = readBreakdowns(stats);
      // without a daily key the API keeps the link's daily rows, so a
      // breakdowns-only run cannot wipe them, checkpoint or not
      const result = await slingshot.putHistory(
        link.id,
        breakdownsOnly
          ? { source: 'shortio', breakdowns: breakdowns.rows }
          : { source: 'shortio', daily: days.daily, breakdowns: breakdowns.rows },
      );
      const entry: DoneEntry = {
        linkId: link.id,
        days: result.days,
        clicks: result.clicks,
        breakdowns: result.breakdowns,
        at: deps.now().toISOString(),
        mode,
        totalClicks: readTotals(stats).totalClicks,
        // the daily clicks sent, after the 10000-day cut
        seriesClicks:
          series.ok && !breakdownsOnly
            ? days.daily.reduce((sum, day) => sum + day.clicks, 0)
            : null,
        breakdownsDropped: breakdowns.dropped,
        daysDropped: days.dropped,
      };
      checkpoint.done[shortioId] = entry;
      await archive.writeJson(checkpointParts, checkpoint);
      report.done += 1;
      deps.out(
        `${step}: ${result.days} ${plural(result.days, 'day', 'days')}, ${result.clicks} ${plural(result.clicks, 'click', 'clicks')}`,
      );
    } catch (error) {
      const limited = error instanceof RateLimitedError;
      // neither would spare the links after this one
      if (limited || error instanceof SessionEndedError) {
        // the checkpoint already holds every finished link
        await archive.writeJson(checkpointParts, checkpoint);
        await writeReport();
        deps.err(error.message);
        return limited ? EXIT.rateLimited : EXIT.problems;
      }
      const reason = describeFailure(error);
      report.failed.push({ shortioId, slug, reason });
      deps.out(`${step}: failed (${reason})`);
    }
  }

  const file = await writeReport();
  const linkWord = (n: number) => plural(n, 'link', 'links');
  deps.out(
    `${host}: ${links.length} imported ${linkWord(links.length)}: ${report.done} done now, ${report.skippedDone} done before, ${report.failed.length} failed.`,
  );
  const mismatched = report.totalsMismatch.length;
  if (mismatched > 0) {
    deps.out(
      `${mismatched} ${linkWord(mismatched)}: short.io's total clicks differ from the imported daily clicks; the totals are in the report.`,
    );
  }
  const cutRows = report.breakdownsDropped.length;
  if (cutRows > 0) {
    deps.out(
      `${cutRows} ${plural(cutRows, 'link had', 'links had')} more than ${MAX_BREAKDOWNS} breakdown rows; the rows with the fewest clicks stay only in the archived stats.`,
    );
  }
  const cutDays = report.daysDropped.length;
  if (cutDays > 0) {
    deps.out(
      `${cutDays} ${plural(cutDays, 'link had', 'links had')} more than ${MAX_DAYS} days; the earliest stay only in the archived stats.`,
    );
  }
  if (keptDaily > 0) {
    deps.out(
      `Skipped ${keptDaily} ${plural(keptDaily, 'link', 'links')} imported with daily clicks; run without --breakdowns-only to refresh ${plural(keptDaily, 'it', 'them')}.`,
    );
  }
  deps.out(`Report written to ${file}.`);
  return report.failed.length > 0 ? EXIT.problems : EXIT.ok;
}
