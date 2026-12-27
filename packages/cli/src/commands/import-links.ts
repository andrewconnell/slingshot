import { Archive } from '../archive.ts';
import {
  archiveDir,
  EXIT,
  parseHostnameArg,
  parseOptions,
  plural,
  UsageError,
} from '../config.ts';
import type { Deps } from '../deps.ts';
import { HttpError } from '../http.ts';
import {
  toCreateBody,
  toUpdateBody,
  type ImportOutcome,
  type ImportReport,
  type ImportWarning,
} from '../import/map.ts';
import { noShortioDomain, shortioFromEnv } from '../shortio/client.ts';
import { isCoveredSlug } from '../shortio/types.ts';
import { slingshotFromEnv } from '../slingshot/client.ts';
import type { ApiLink } from '../slingshot/types.ts';

const OUTCOMES: ImportOutcome[] = [
  'created',
  'updated',
  'unchanged',
  'skipped',
  'failed',
];

function readOg(value: string | undefined): 'fetch' | 'skip' {
  if (value === undefined || value === 'fetch' || value === 'skip') {
    return value ?? 'fetch';
  }
  throw new UsageError('--og must be fetch or skip.');
}

/** `<code>: <message>` for an API answer, the message alone otherwise. */
function describeFailure(error: HttpError): string {
  return error.code === null ? error.message : `${error.code}: ${error.message}`;
}

/**
 * Creates or updates Slingshot links from a domain's short.io links,
 * keyed by short.io id, so running it again writes only what changed.
 * short.io's raw export is archived before any write. It refuses once
 * the domain has a live verify report, that is after cutover. short.io's
 * root and catch-all links are skipped without failing the run, because
 * the Slingshot domain's own settings serve them.
 */
export async function importLinks(
  args: string[],
  deps: Deps,
): Promise<number> {
  const { values } = parseOptions(args, {
    domain: { type: 'string' },
    'archive-dir': { type: 'string' },
    'api-url': { type: 'string' },
    og: { type: 'string' },
    'dry-run': { type: 'boolean' },
  });
  if (values.domain === undefined) {
    throw new UsageError('Pass --domain <hostname>.');
  }
  const host = parseHostnameArg(values.domain);
  const og = readOg(values.og);
  const dryRun = values['dry-run'] === true;
  const slingshot = slingshotFromEnv(deps, values['api-url']);
  const shortio = shortioFromEnv(deps);
  const archive = new Archive(archiveDir(deps, values['archive-dir']));

  // after cutover Slingshot holds the newer edits, and short.io's
  // stale values would overwrite them
  const liveReport = [host, 'verify-report-live.json'];
  if ((await archive.readJson(liveReport)) !== null) {
    throw new UsageError(
      `short.io links can't be imported after cutover, because a live report exists and an import would undo edits made in Slingshot; delete ${archive.path(...liveReport)} to import them again on purpose.`,
    );
  }

  const target = await slingshot.getDomain(host);
  if (target === null) {
    throw new UsageError(
      `${host} is not a Slingshot domain yet. Create it with POST /api/domains first.`,
    );
  }
  const listed = await shortio.listDomains();
  const domain = listed.domains.find((d) => d.hostname === host);
  if (domain === undefined) throw noShortioDomain(host, listed.unparsed);
  const { raw, links, unparsed } = await shortio.listLinks(domain.id);
  await archive.writeJson([host, 'shortio-links.json'], raw);

  const existing = new Map<string, ApiLink>();
  for await (const link of slingshot.listLinks(host)) {
    if (link.shortioId !== null) existing.set(link.shortioId, link);
  }

  const counts = Object.fromEntries(
    OUTCOMES.map((outcome) => [outcome, 0]),
  ) as Record<ImportOutcome, number>;
  const covered = new Set<string | null>();
  let harmlessSkips = 0;
  const entries: ImportReport['links'] = [];
  const listedIds = new Set(links.map((link) => link.idString));
  const orphans: ImportReport['orphans'] = [];
  for (const [shortioId, found] of existing) {
    if (!listedIds.has(shortioId)) {
      orphans.push({ linkId: found.id, shortioId, slug: found.slug });
    }
  }

  // the report lists what this run did even when an error stops it;
  // a re-run picks up the rest
  try {
    for (const link of links) {
      const entry: ImportReport['links'][number] = {
        idString: link.idString,
        slug: link.slug,
        outcome: 'unchanged',
      };
      const made = toCreateBody(link, host, og);
      const found = existing.get(link.idString);
      if (found !== undefined) entry.linkId = found.id;
      if (!made.ok) {
        entry.outcome = 'skipped';
        entry.reason = made.reason;
        if (isCoveredSlug(link.slug)) {
          covered.add(link.slug);
          // an earlier import under another slug is still served
          if (found === undefined) harmlessSkips += 1;
        }
      } else {
        const warnings: ImportWarning[] = made.warnings;
        if (warnings.length > 0) entry.warnings = warnings;
        const patch = found === undefined ? null : toUpdateBody(link, found, og);
        try {
          if (found === undefined) {
            entry.outcome = 'created';
            if (!dryRun) entry.linkId = (await slingshot.createLink(made.body)).id;
          } else if (patch !== null) {
            entry.outcome = 'updated';
            if (!dryRun) await slingshot.updateLink(found.id, patch);
          }
        } catch (error) {
          // a lost response to a create is picked up by the next run
          if (!(error instanceof HttpError)) throw error;
          entry.outcome = 'failed';
          entry.reason =
            describeFailure(error) +
            (error.code === 'shortio_id_taken'
              ? '; run import-links again to pick it up'
              : '');
        }
      }
      counts[entry.outcome] += 1;
      entries.push(entry);
      if (entry.outcome !== 'unchanged') {
        const reason = entry.reason === undefined ? '' : `: ${entry.reason}`;
        deps.out(
          `${entry.outcome} ${entry.slug ?? '(no slug)'} (${entry.idString})${reason}`,
        );
      }
      if (entry.outcome === 'skipped' && found !== undefined) {
        deps.out(
          `${entry.slug ?? '(no slug)'}: skipped (${entry.reason}), but Slingshot still serves the earlier import (link ${found.id}).`,
        );
      }
    }
  } finally {
    if (!dryRun) {
      const report: ImportReport = {
        version: 1,
        domain: host,
        generatedAt: deps.now().toISOString(),
        counts,
        links: entries,
        orphans,
      };
      await archive.writeJson([host, 'import-report.json'], report);
    }
  }

  const kept = (n: number) => plural(n, 'link', 'links');
  if (unparsed > 0) {
    deps.out(`${unparsed} short.io ${kept(unparsed)} could not be parsed.`);
  }
  deps.out(
    `${host}: ${links.length} short.io ${kept(links.length)}: ${counts.created} created, ${counts.updated} updated, ${counts.unchanged} unchanged, ${counts.skipped} skipped, ${counts.failed} failed.`,
  );
  if (orphans.length > 0) {
    deps.out(
      `${orphans.length} Slingshot ${plural(orphans.length, 'link has', 'links have')} a short.io id that short.io no longer lists.`,
    );
  }
  const warned = entries.filter(
    (entry) => entry.outcome !== 'failed' && entry.warnings !== undefined,
  ).length;
  if (warned > 0) {
    deps.out(
      `${warned} ${kept(warned)} imported with warnings (cut titles, dropped tags or short.io features Slingshot does not keep).` +
        (dryRun
          ? ''
          : ` See ${archive.path(host, 'import-report.json')}.`),
    );
  }
  if (
    covered.has('') &&
    target.rootDestination === null &&
    target.fallbackUrl === null
  ) {
    deps.err(
      `${host}: short.io has a root link, but the Slingshot domain has no rootDestination or redirect fallback, so / will answer 404.`,
    );
  }
  if (covered.has('*') && target.fallbackUrl === null) {
    deps.err(
      `${host}: short.io has a catch-all link (*), but the Slingshot domain has no redirect fallback, so unknown slugs will answer 404.`,
    );
  }
  if (dryRun) deps.out('Dry run: nothing was written to Slingshot.');
  return counts.skipped > harmlessSkips || counts.failed > 0 || unparsed > 0
    ? EXIT.problems
    : EXIT.ok;
}
