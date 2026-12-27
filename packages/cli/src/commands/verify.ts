import { VERIFY_HOST_HEADER } from '@andrewconnell/slingshot-core/verify';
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
import { Pacer, RateLimitedError } from '../http.ts';
import { isObj } from '../json.ts';
import { noShortioDomain, shortioFromEnv } from '../shortio/client.ts';
import { isCoveredSlug, TRACKING_WARNING } from '../shortio/types.ts';
import { slingshotFromEnv } from '../slingshot/client.ts';
import { verifyDiscovery } from '../discovery/verify.ts';
import {
  PROBE_ATTEMPTS,
  probeUrl,
  RATE_LIMITED,
  type Observed,
} from '../probe.ts';

export {
  probeUrl,
  VERIFY_TIMEOUT_MS,
  VERIFY_USER_AGENT,
  type Observed,
} from '../probe.ts';

export interface Mismatch {
  slug: string;
  expected: Observed | null;
  actual: Observed | null;
  hint: string | null;
}

export interface VerifyReport {
  version: 1;
  domain: string;
  mode: 'via' | 'live';
  checkedAt: string;
  checked: number;
  mismatches: Mismatch[];
  /** Slugs that match with their query parameters in another order. */
  reordered: string[];
  /** Slugs whose short.io answer was a tracking page. */
  trackingPages: string[];
}

/** Why a match is not an exact one. */
export type Accepted = 'reordered' | 'tracking-page';

const EXPECTED_FILE = 'verify-expected.json';
const PREVIOUS_FILE = 'verify-expected.previous.json';
const reportFile = (mode: 'via' | 'live') => `verify-report-${mode}.json`;
const NOT_RECORDED = 'not recorded';
const NOT_RECORDED_NOTE =
  'not recorded before cutover; check it by hand against short.io';
const NOT_IMPORTED = 'no imported Slingshot link';
/** A host that limits this many slugs in a row is not worth asking on. */
const MAX_LIMITED_IN_A_ROW = 3;

function decoded(value: string): string | null {
  try {
    return decodeURI(value);
  } catch {
    return null;
  }
}

/** The hint for two Locations that differ, or null. */
function locationHint(a: string | null, b: string | null): string | null {
  if (a === null || b === null) return 'Location missing on one side';
  const decodedA = decoded(a);
  if (decodedA !== null && decodedA === decoded(b)) {
    return 'same URL with different percent-encoding';
  }
  return null;
}

/** Everything but the query, and the raw pairs sorted by key. */
function byKey(url: string): { rest: string; pairs: string } {
  // every string matches
  const [, path = '', query, hash = ''] =
    /^([^?#]*)(?:\?([^#]*))?(#.*)?$/s.exec(url) as RegExpExecArray;
  const key = (pair: string) => pair.split('=', 1)[0] as string;
  // the sort is stable, so repeated keys keep their order
  const pairs = (query ?? '').split('&').sort((x, y) => {
    const [a, b] = [key(x), key(y)];
    return a < b ? -1 : a > b ? 1 : 0;
  });
  return {
    rest: `${path}${query === undefined ? '' : '?'}${hash}`,
    pairs: pairs.join('&'),
  };
}

/**
 * The redirect Worker appends a link's UTMs in a fixed order, so the
 * order of parameters with different keys may differ. Their raw text
 * may not, nor the order of repeated keys.
 */
function sameButReordered(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return false;
  const [x, y] = [byKey(a), byKey(b)];
  return x.rest === y.rest && x.pairs === y.pairs;
}

const REDIRECTS: readonly number[] = [301, 302, 307, 308];

/**
 * A match needs the same status and the same raw Location string, with
 * two accepted differences that are reported: the order of the query
 * parameters, and a tracking page, whose own status hides short.io's
 * and which any redirect to the same URL matches. A hint explains a
 * near miss but never excuses it.
 */
export function compareObserved(
  expected: Observed,
  actual: Observed,
): { match: boolean; hint: string | null; accepted: Accepted[] } {
  if ('error' in expected || 'error' in actual) {
    return { match: false, hint: null, accepted: [] };
  }
  const isPage = expected.metaRefresh === true;
  const sameStatus = isPage
    ? REDIRECTS.includes(actual.status)
    : expected.status === actual.status;
  const isExact = expected.location === actual.location;
  const isReordered =
    !isExact && sameButReordered(expected.location, actual.location);
  if (!isExact && !isReordered) {
    const hint = locationHint(expected.location, actual.location);
    return { match: false, hint, accepted: [] };
  }
  if (!sameStatus) return { match: false, hint: null, accepted: [] };
  const accepted: Accepted[] = [];
  if (isPage) accepted.push('tracking-page');
  if (isReordered) accepted.push('reordered');
  return { match: true, hint: null, accepted };
}

function isLimited(o: Observed): boolean {
  return 'error' in o && o.error === RATE_LIMITED;
}

function show(o: Observed): string {
  if ('error' in o) return `error (${o.error})`;
  const page = o.metaRefresh === true ? ' (meta refresh)' : '';
  return `${o.status} ${o.location ?? '-'}${page}`;
}

function parseObserved(x: unknown): Observed | null {
  if (!isObj(x)) return null;
  if (typeof x.error === 'string') return { error: x.error };
  if (
    typeof x.status === 'number' &&
    (x.location === null || typeof x.location === 'string')
  ) {
    return {
      status: x.status,
      location: x.location,
      ...(x.metaRefresh === true ? { metaRefresh: true as const } : {}),
    };
  }
  return null;
}

function readExpected(
  raw: unknown,
  host: string,
  file: string,
): Map<string, Observed> {
  const bad = new Error(`${file} is not a verify record for ${host}.`);
  if (
    !isObj(raw) ||
    raw.version !== 1 ||
    raw.domain !== host ||
    !isObj(raw.expected)
  ) {
    throw bad;
  }
  const map = new Map<string, Observed>();
  for (const [slug, value] of Object.entries(raw.expected)) {
    const observed = parseObserved(value);
    if (observed === null) throw bad;
    map.set(slug, observed);
  }
  return map;
}

/**
 * Compares the status and Location short.io serves with what Slingshot
 * serves. `--via` checks every slug short.io lists for the domain and
 * every slug imported from short.io, asking short.io on the domain and
 * Slingshot through the redirect Worker's verify hostname (before DNS
 * moves), and records short.io's answers; a short.io slug without an
 * imported Slingshot link is always a mismatch, except the root and
 * catch-all links, which the domain's settings serve and which are
 * compared like any other. Answers that are mostly errors are not
 * recorded. `--live` re-checks the live domain against
 * that record after cutover. Any mismatch, failed request or short.io
 * link that cannot be checked exits 1; a host that keeps answering 429
 * stops the run with a RateLimitedError and nothing is written.
 */
export async function verify(args: string[], deps: Deps): Promise<number> {
  const { values } = parseOptions(args, {
    domain: { type: 'string' },
    via: { type: 'string' },
    live: { type: 'boolean' },
    discovery: { type: 'boolean' },
    'archive-dir': { type: 'string' },
    'api-url': { type: 'string' },
    'interval-ms': { type: 'string' },
  });
  if (values.domain === undefined) {
    throw new UsageError('Pass --domain <hostname>.');
  }
  const host = parseHostnameArg(values.domain);
  const isLive = values.live === true;
  const modes = [values.via !== undefined, isLive, values.discovery === true];
  if (modes.filter(Boolean).length !== 1) {
    throw new UsageError(
      'Pass exactly one of --via <hostname>, --live or --discovery.',
    );
  }
  // before the archive, short.io or the API token are touched
  if (values.discovery === true) {
    return verifyDiscovery(deps, host, values['api-url']);
  }
  const via = values.via === undefined ? null : parseHostnameArg(values.via);
  if (via === host) {
    throw new UsageError(
      '--via must be the verify hostname, not the domain itself.',
    );
  }
  const intervalMs = readInterval(values['interval-ms']) ?? 100;
  const archive = new Archive(archiveDir(deps, values['archive-dir']));
  // only a recording reads short.io's own link list
  const shortio = isLive ? null : shortioFromEnv(deps);

  if (!isLive) {
    // after cutover the domain answers from Slingshot, so a new
    // recording would hold Slingshot's own answers
    const liveReport = archive.path(host, reportFile('live'));
    if ((await archive.readJson([host, reportFile('live')])) !== null) {
      throw new UsageError(
        `short.io's answers can't be recorded after cutover, because a live report exists; delete ${liveReport} to record them again on purpose.`,
      );
    }
  }

  let recorded: Map<string, Observed> | null = null;
  if (isLive) {
    const parts = [host, EXPECTED_FILE];
    const raw = await archive.readJson(parts);
    if (raw === null) {
      throw new UsageError('Run verify --via first, before cutover.');
    }
    recorded = readExpected(raw, host, archive.path(...parts));
  }

  const slingshot = slingshotFromEnv(deps, values['api-url']);
  const slugs: string[] = [];
  for await (const link of slingshot.listLinks(host)) {
    if (link.source === 'shortio-import') slugs.push(link.slug);
  }
  if (slugs.length === 0) {
    deps.err(`No imported links on ${host}. Run import-links first.`);
    return EXIT.problems;
  }

  // a short.io link the import skipped or never saw, or whose slug
  // another Slingshot link holds, still breaks at cutover
  const imported = new Set(slugs);
  let unparsed = 0;
  let slugless = 0;
  if (shortio !== null) {
    const listed = await shortio.listDomains();
    const domain = listed.domains.find((d) => d.hostname === host);
    if (domain === undefined) throw noShortioDomain(host, listed.unparsed);
    if (domain.features.includes('domain-tracking-integration')) {
      deps.err(`${host}: ${TRACKING_WARNING}`);
    }
    const found = await shortio.listLinks(domain.id);
    unparsed = found.unparsed;
    const union = new Set(slugs);
    for (const link of found.links) {
      if (link.slug === null) slugless += 1;
      else if (!union.has(link.slug)) {
        union.add(link.slug);
        slugs.push(link.slug);
      }
    }
  }

  const pacer = new Pacer(intervalMs, deps);
  const path = (slug: string) => `https://${host}/${encodeURIComponent(slug)}`;
  const mismatches: Mismatch[] = [];
  const reordered: string[] = [];
  const trackingPages: string[] = [];
  const expectedAnswers = new Map<string, Observed>();

  let limitedInARow = 0;

  // --live checks what was recorded, then reports what was not
  const checked = recorded === null ? slugs : [...recorded.keys()];
  for (const slug of checked) {
    await pacer.wait();
    let expected: Observed;
    let actual: Observed;
    if (recorded === null) {
      expected = await probeUrl(deps, path(slug), { readRefresh: true });
      expectedAnswers.set(slug, expected);
      actual = await probeUrl(
        deps,
        `https://${via}/${encodeURIComponent(slug)}`,
        { headers: { [VERIFY_HOST_HEADER]: host } },
      );
    } else {
      expected = recorded.get(slug) as Observed;
      actual = await probeUrl(deps, path(slug));
    }
    // a recorded answer says nothing about the host's limit now
    const shortioLimited = recorded === null && isLimited(expected);
    if (shortioLimited || isLimited(actual)) {
      limitedInARow += 1;
      if (limitedInARow === MAX_LIMITED_IN_A_ROW) {
        const limitedHost = shortioLimited || via === null ? host : via;
        throw new RateLimitedError(limitedHost, 429, PROBE_ATTEMPTS);
      }
    } else {
      limitedInARow = 0;
    }
    const { match, hint, accepted } = compareObserved(expected, actual);
    if (recorded === null && !imported.has(slug) && !isCoveredSlug(slug)) {
      mismatches.push({ slug, expected, actual, hint: NOT_IMPORTED });
    } else if (!match) {
      mismatches.push({ slug, expected, actual, hint });
    } else {
      if (accepted.includes('reordered')) reordered.push(slug);
      if (accepted.includes('tracking-page')) trackingPages.push(slug);
    }
  }
  let total = checked.length;
  if (recorded !== null) {
    for (const slug of slugs) {
      if (recorded.has(slug)) continue;
      total += 1;
      mismatches.push({ slug, expected: null, actual: null, hint: NOT_RECORDED });
    }
  }

  const unusable = [...expectedAnswers.values()].filter(
    (answer) => 'error' in answer,
  ).length;
  if (unusable * 2 > expectedAnswers.size) {
    const advice = [...expectedAnswers.values()].some(isLimited)
      ? ' Raise --interval-ms and run verify --via again.'
      : '';
    deps.err(
      `${unusable} of ${expectedAnswers.size} short.io answers are unusable, so they were not recorded. Each mismatch names its reason.${advice}`,
    );
  } else if (recorded === null) {
    const earlier = await archive.readJson([host, EXPECTED_FILE]);
    if (earlier !== null) await archive.writeJson([host, PREVIOUS_FILE], earlier);
    await archive.writeJson([host, EXPECTED_FILE], {
      version: 1,
      domain: host,
      recordedAt: deps.now().toISOString(),
      // fromEntries, so a slug named __proto__ stays a key
      expected: Object.fromEntries(expectedAnswers),
    });
  }
  const report: VerifyReport = {
    version: 1,
    domain: host,
    mode: recorded === null ? 'via' : 'live',
    checkedAt: deps.now().toISOString(),
    checked: total,
    mismatches,
    reordered,
    trackingPages,
  };
  await archive.writeJson([host, reportFile(report.mode)], report);

  for (const m of mismatches) {
    const name = m.slug === '' ? '(root)' : m.slug;
    if (m.expected === null || m.actual === null) {
      deps.out(
        `MISMATCH ${name}: ${NOT_RECORDED_NOTE}`,
      );
      continue;
    }
    const hint = m.hint === null ? '' : ` (${m.hint})`;
    deps.out(
      `MISMATCH ${name}: short.io ${show(m.expected)} | slingshot ${show(m.actual)}${hint}`,
    );
  }
  const kept = (n: number) => plural(n, 'link', 'links');
  if (unparsed > 0) {
    deps.out(`${unparsed} short.io ${kept(unparsed)} could not be parsed.`);
  }
  if (slugless > 0) {
    deps.out(
      `${slugless} short.io ${plural(slugless, 'link has', 'links have')} no slug and could not be checked.`,
    );
  }
  if (reordered.length > 0) {
    deps.out(
      `${reordered.length} ${plural(reordered.length, 'slug matches with its', 'slugs match with their')} query parameters in a different order.`,
    );
  }
  if (trackingPages.length > 0) {
    deps.out(
      `${trackingPages.length} ${plural(trackingPages.length, 'slug matches through a short.io tracking page; its', 'slugs match through a short.io tracking page; their')} redirect status could not be checked.`,
    );
  }
  deps.out(
    `${host}: ${total} ${plural(total, 'slug', 'slugs')} checked, ${mismatches.length} ${plural(mismatches.length, 'mismatch', 'mismatches')}.`,
  );
  return mismatches.length === 0 && unparsed === 0 && slugless === 0
    ? EXIT.ok
    : EXIT.problems;
}
