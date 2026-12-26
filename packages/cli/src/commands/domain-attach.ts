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
import {
  cloudflareFromEnv,
  REDIRECT_WORKER,
  type CloudflareClient,
  type DnsRecord,
  type NewDnsRecord,
} from '../cloudflare/client.ts';
import {
  describeRecord,
  errorSentence,
  RATE_LIMITED,
  RUN_AGAIN_LATER,
} from '../cloudflare/messages.ts';
import { AGENT_RECORDS_FOLLOW_UP } from '../discovery/attach.ts';
import { RateLimitedError } from '../http.ts';
import { isObj } from '../json.ts';
import {
  hasSlingshotAuth,
  slingshotFromEnv,
} from '../slingshot/client.ts';

export interface AttachContext {
  hostname: string;
  zone: { id: string; name: string };
  cloudflare: CloudflareClient;
  archive: Archive;
  deps: Deps;
  dryRun: boolean;
  verificationHost: boolean;
  /** The Slingshot API origin, or null when no API is configured. */
  adminOrigin: string | null;
}

export interface AttachFollowUp {
  name: string;
  /** Returns an exit code; a non-zero one ends the run. */
  run(ctx: AttachContext): Promise<number>;
}

// Steps that run after the hostname is attached, in order.
export const ATTACH_FOLLOW_UPS: readonly AttachFollowUp[] = [AGENT_RECORDS_FOLLOW_UP];

const USAGE = 'Usage: slingshot domain attach <hostname> [options]';
const BLOCKING_TYPES = new Set(['A', 'AAAA', 'CNAME']);

/**
 * Puts back every saved record the zone no longer has, judged from a
 * fresh listing and not from a count of what was deleted. Every
 * missing record is tried, even after one fails. A listing that fails
 * throws; otherwise the result says how many of the missing records
 * were put back and what the first failure was.
 */
async function restoreRecords(
  cloudflare: CloudflareClient,
  zoneId: string,
  host: string,
  saved: DnsRecord[],
): Promise<{ restored: number; missing: number; failure: unknown }> {
  const now = await cloudflare.listDnsRecords(zoneId, host, true);
  const missing = saved.filter(
    (record) =>
      !now.some(
        (r) =>
          r.type === record.type &&
          r.name === record.name &&
          r.content === record.content,
      ),
  );
  let restored = 0;
  let failure: unknown = null;
  for (const record of missing) {
    const body: NewDnsRecord = {
      type: record.type,
      name: record.name,
      content: record.content,
      ttl: record.ttl,
      proxied: record.proxied,
    };
    const raw = record.raw;
    if (typeof raw.comment === 'string') body.comment = raw.comment;
    if (
      Array.isArray(raw.tags) &&
      raw.tags.every((tag) => typeof tag === 'string')
    ) {
      body.tags = raw.tags as string[];
    }
    if (isObj(raw.settings)) body.settings = raw.settings;
    try {
      await cloudflare.createDnsRecord(zoneId, body);
      restored += 1;
    } catch (error) {
      failure ??= error;
    }
  }
  return { restored, missing: missing.length, failure };
}

/** The `domain` command: only `attach` exists. */
export function domain(args: string[], deps: Deps): Promise<number> {
  if (args[0] !== 'attach') return Promise.reject(new UsageError(USAGE));
  return domainAttach(args.slice(1), deps);
}

/**
 * Attaches a hostname to the redirect Worker as a Workers Custom
 * Domain, with the operator's own Cloudflare token. Existing address
 * records block the attach unless `--replace-records`, which saves
 * them first and puts them back if the attach fails. With
 * `--verification-host` the hostname must not be a Slingshot domain,
 * checked when there is a token or a stored session for the API.
 */
export async function domainAttach(
  args: string[],
  deps: Deps,
  followUps: readonly AttachFollowUp[] = ATTACH_FOLLOW_UPS,
): Promise<number> {
  const { values, positionals } = parseOptions(
    args,
    {
      'verification-host': { type: 'boolean' },
      'replace-records': { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      'archive-dir': { type: 'string' },
      'api-url': { type: 'string' },
      'account-id': { type: 'string' },
    },
    true,
  );
  if (positionals.length !== 1) throw new UsageError(USAGE);
  const host = parseHostnameArg(positionals[0] as string);
  const dryRun = values['dry-run'] === true;
  const replace = values['replace-records'] === true;
  const archive = new Archive(archiveDir(deps, values['archive-dir']));
  const cloudflare = cloudflareFromEnv(deps, values['account-id']);
  const verificationHost = values['verification-host'] === true;
  // the verify hostname needs no Slingshot domain, but when the API can
  // be called it is checked not to be one
  const checkSlingshot =
    !verificationHost || hasSlingshotAuth(deps, values['api-url']);
  const slingshot = checkSlingshot
    ? slingshotFromEnv(deps, values['api-url'])
    : null;

  if (slingshot !== null) {
    const known = (await slingshot.getDomain(host)) !== null;
    if (verificationHost && known) {
      deps.err(
        `${host} is a Slingshot domain, so it cannot be the verify hostname: its visitors would get 404 for every slug.`,
      );
      return EXIT.problems;
    }
    if (!verificationHost && !known) {
      deps.err(
        `${host} is not a Slingshot domain. Create it first, or pass --verification-host for the verify hostname.`,
      );
      return EXIT.problems;
    }
  }

  const zone = await cloudflare.findZone(host);
  if (zone === null) {
    deps.err(`No Cloudflare zone for ${host} in this account.`);
    return EXIT.problems;
  }
  const ctx: AttachContext = {
    hostname: host,
    zone,
    cloudflare,
    archive,
    deps,
    dryRun,
    verificationHost,
    adminOrigin: slingshot?.apiUrl ?? null,
  };
  const runFollowUps = async (): Promise<number> => {
    for (const followUp of followUps) {
      const code = await followUp.run(ctx);
      if (code !== EXIT.ok) return code;
    }
    return EXIT.ok;
  };

  const attached = await cloudflare.listWorkerDomains(host);
  const other = attached.find((d) => d.service !== REDIRECT_WORKER);
  if (other !== undefined) {
    deps.err(
      `${host} is attached to ${other.service}. Detach it in the Cloudflare dashboard first.`,
    );
    return EXIT.problems;
  }
  if (attached.length > 0) {
    deps.out(`${host} is already attached to ${REDIRECT_WORKER}.`);
    return runFollowUps();
  }

  const records = (await cloudflare.listDnsRecords(zone.id, host)).filter((r) =>
    BLOCKING_TYPES.has(r.type),
  );
  if (records.length > 0 && !replace) {
    deps.err(
      `${records.length} DNS ${plural(records.length, 'record blocks', 'records block')} the attach for ${host}:`,
    );
    for (const record of records) deps.err(`  ${describeRecord(record)}`);
    deps.err(
      `This is the cutover step for ${host}. Run verify --via first, then rerun with --replace-records.`,
    );
    return EXIT.problems;
  }

  if (dryRun) {
    for (const record of records) deps.out(`Would delete ${describeRecord(record)}`);
    deps.out(
      `Would attach ${host} to ${REDIRECT_WORKER} (zone ${zone.name}).`,
    );
    return runFollowUps();
  }

  let file: string | null = null;
  if (records.length > 0) {
    // one file per run, so a re-run never replaces records an earlier
    // run deleted
    const stamp = deps.now().toISOString().replace(/[:.]/g, '-');
    file = await archive.writeJson([host, `dns-records-before-attach-${stamp}.json`], {
      version: 1,
      hostname: host,
      zone,
      savedAt: deps.now().toISOString(),
      records: records.map((r) => r.raw),
    });
    deps.out(
      `Saved ${records.length} DNS ${plural(records.length, 'record', 'records')} to ${file}.`,
    );
  }

  let stage: 'Delete' | 'Attach' = 'Delete';
  try {
    for (const record of records) {
      await cloudflare.deleteDnsRecord(zone.id, record.id);
    }
    stage = 'Attach';
    await cloudflare.attachWorkerDomain({
      hostname: host,
      zoneId: zone.id,
      zoneName: zone.name,
    });
  } catch (error) {
    const limited = error instanceof RateLimitedError;
    const reason = `${stage} failed: ${errorSentence(error)}`;
    if (file === null) {
      if (limited) {
        deps.err(`${RATE_LIMITED} Nothing changed. ${RUN_AGAIN_LATER}`);
        return EXIT.rateLimited;
      }
      deps.err(reason);
      return EXIT.problems;
    }
    const manual = (detail: string) =>
      `Restore failed: ${detail} Restore the records in ${file} in the Cloudflare dashboard now.`;
    let result: Awaited<ReturnType<typeof restoreRecords>>;
    try {
      result = await restoreRecords(cloudflare, zone.id, host, records);
    } catch (failure) {
      // a rate-limit line would tell the operator to run it again
      if (!limited) deps.err(reason);
      deps.err(manual(errorSentence(failure)));
      return EXIT.problems;
    }
    const { restored, missing } = result;
    if (result.failure !== null) {
      if (!limited) deps.err(reason);
      deps.err(
        manual(
          `${errorSentence(result.failure)} Restored ${restored} of ${missing} DNS ${plural(missing, 'record', 'records')}.`,
        ),
      );
      return EXIT.problems;
    }
    if (limited) {
      deps.err(
        `${RATE_LIMITED} Nothing changed and the DNS records are restored. ${RUN_AGAIN_LATER}`,
      );
      return EXIT.rateLimited;
    }
    deps.err(
      `${reason} Restored ${restored} DNS ${plural(restored, 'record', 'records')} from ${file}.`,
    );
    return EXIT.problems;
  }

  // the verify hostname gets no agent discovery records
  const remove = verificationHost
    ? 'the Custom Domain'
    : 'the three _agents records and the Custom Domain';
  deps.out(
    `Attached ${host} to ${REDIRECT_WORKER} (zone ${zone.name}).` +
      (file === null
        ? ''
        : ` Rollback: delete ${remove}, then restore the records in ${file}.`),
  );
  return runFollowUps();
}
