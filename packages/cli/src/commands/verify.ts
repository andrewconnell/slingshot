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
import { Pacer } from '../http.ts';
import { isObj } from '../json.ts';
import { noShortioDomain, shortioFromEnv } from '../shortio/client.ts';
import { slingshotFromEnv } from '../slingshot/client.ts';
import { VERSION } from '../version.ts';

export const VERIFY_USER_AGENT = `SlingshotVerifyBot/${VERSION} (+https://github.com/andrewconnell/slingshot)`;
export const VERIFY_TIMEOUT_MS = 15000;

/** What one request answered: a status and Location, or why it failed. */
export type Observed =
  | { status: number; location: string | null }
  | { error: string };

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
}

const EXPECTED_FILE = 'verify-expected.json';
const PREVIOUS_FILE = 'verify-expected.previous.json';
const reportFile = (mode: 'via' | 'live') => `verify-report-${mode}.json`;
const NOT_RECORDED = 'not recorded';
const NOT_RECORDED_NOTE =
  'not recorded before cutover; check it by hand against short.io';
const NOT_IMPORTED = 'no imported Slingshot link';

/**
 * One GET without following redirects. A failure is an answer too
 * (`{ error }`), so one dead slug never stops the run; the error's
 * cause is dropped because it can carry request details.
 */
export async function probeUrl(
  deps: Deps,
  url: string,
  headers: Record<string, string> = {},
): Promise<Observed> {
  try {
    const res = await deps.fetch(url, {
      method: 'GET',
      redirect: 'manual',
      headers: { 'user-agent': VERIFY_USER_AGENT, ...headers },
      signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
    });
    const observed = { status: res.status, location: res.headers.get('location') };
    // the answer is in; a body that will not close does not undo it
    await res.body?.cancel().catch(() => undefined);
    return observed;
  } catch (error) {
    const timedOut =
      error instanceof DOMException &&
      (error.name === 'TimeoutError' || error.name === 'AbortError');
    return { error: timedOut ? 'timed out' : 'request failed' };
  }
}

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
  const [pathA = '', queryA] = a.split(/\?(.*)/s);
  const [pathB = '', queryB] = b.split(/\?(.*)/s);
  if (
    pathA === pathB &&
    queryA !== undefined &&
    queryB !== undefined &&
    queryA.split('&').sort().join('&') === queryB.split('&').sort().join('&')
  ) {
    return 'same parameters in a different order';
  }
  const decodedA = decoded(a);
  if (decodedA !== null && decodedA === decoded(b)) {
    return 'same URL with different percent-encoding';
  }
  return null;
}

/**
 * Strict by design: a match needs the same status and the same raw
 * Location string. A hint explains a near miss but never excuses it.
 */
export function compareObserved(
  expected: Observed,
  actual: Observed,
): { match: boolean; hint: string | null } {
  if ('error' in expected || 'error' in actual) {
    return { match: false, hint: null };
  }
  const sameLocation = expected.location === actual.location;
  return {
    match: expected.status === actual.status && sameLocation,
    hint: sameLocation ? null : locationHint(expected.location, actual.location),
  };
}

function show(o: Observed): string {
  return 'error' in o ? `error (${o.error})` : `${o.status} ${o.location ?? '-'}`;
}

function parseObserved(x: unknown): Observed | null {
  if (!isObj(x)) return null;
  if (typeof x.error === 'string') return { error: x.error };
  if (
    typeof x.status === 'number' &&
    (x.location === null || typeof x.location === 'string')
  ) {
    return { status: x.status, location: x.location };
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
 * imported Slingshot link is always a mismatch. `--live` re-checks the
 * live domain against that record after cutover. Any mismatch, failed
 * request or short.io link that cannot be checked exits 1.
 */
export async function verify(args: string[], deps: Deps): Promise<number> {
  const { values } = parseOptions(args, {
    domain: { type: 'string' },
    via: { type: 'string' },
    live: { type: 'boolean' },
    'archive-dir': { type: 'string' },
    'api-url': { type: 'string' },
    'interval-ms': { type: 'string' },
  });
  if (values.domain === undefined) {
    throw new UsageError('Pass --domain <hostname>.');
  }
  const host = parseHostnameArg(values.domain);
  const isLive = values.live === true;
  if ((values.via === undefined) === !isLive) {
    throw new UsageError('Pass exactly one of --via <hostname> or --live.');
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
  const expectedAnswers = new Map<string, Observed>();

  // --live checks what was recorded, then reports what was not
  const checked = recorded === null ? slugs : [...recorded.keys()];
  for (const slug of checked) {
    await pacer.wait();
    let expected: Observed;
    let actual: Observed;
    if (recorded === null) {
      expected = await probeUrl(deps, path(slug));
      expectedAnswers.set(slug, expected);
      actual = await probeUrl(
        deps,
        `https://${via}/${encodeURIComponent(slug)}`,
        { [VERIFY_HOST_HEADER]: host },
      );
    } else {
      expected = recorded.get(slug) as Observed;
      actual = await probeUrl(deps, path(slug));
    }
    const { match, hint } = compareObserved(expected, actual);
    if (recorded === null && !imported.has(slug)) {
      mismatches.push({ slug, expected, actual, hint: NOT_IMPORTED });
    } else if (!match) {
      mismatches.push({ slug, expected, actual, hint });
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

  if (recorded === null) {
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
  };
  await archive.writeJson([host, reportFile(report.mode)], report);

  for (const m of mismatches) {
    if (m.expected === null || m.actual === null) {
      deps.out(
        `MISMATCH ${m.slug}: ${NOT_RECORDED_NOTE}`,
      );
      continue;
    }
    const hint = m.hint === null ? '' : ` (${m.hint})`;
    deps.out(
      `MISMATCH ${m.slug}: short.io ${show(m.expected)} | slingshot ${show(m.actual)}${hint}`,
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
  deps.out(
    `${host}: ${total} ${plural(total, 'slug', 'slugs')} checked, ${mismatches.length} ${plural(mismatches.length, 'mismatch', 'mismatches')}.`,
  );
  return mismatches.length === 0 && unparsed === 0 && slugless === 0
    ? EXIT.ok
    : EXIT.problems;
}
