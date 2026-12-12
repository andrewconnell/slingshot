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
} from '../cloudflare/client.ts';
import { slingshotFromEnv } from '../slingshot/client.ts';

export interface AttachContext {
  hostname: string;
  zone: { id: string; name: string };
  cloudflare: CloudflareClient;
  archive: Archive;
  deps: Deps;
  dryRun: boolean;
}

export interface AttachFollowUp {
  name: string;
  run(ctx: AttachContext): Promise<void>;
}

// Steps that run after the hostname is attached. Issue #8 adds the DNS-AID record writer here.
export const ATTACH_FOLLOW_UPS: readonly AttachFollowUp[] = [];

const USAGE = 'Usage: slingshot domain attach <hostname> [options]';
const RECORDS_FILE = 'dns-records-before-attach.json';
const BLOCKING_TYPES = new Set(['A', 'AAAA', 'CNAME']);

const describe = (r: DnsRecord) => `${r.type} ${r.name} → ${r.content}`;

/** The `domain` command: only `attach` exists. */
export function domain(args: string[], deps: Deps): Promise<number> {
  if (args[0] !== 'attach') return Promise.reject(new UsageError(USAGE));
  return domainAttach(args.slice(1), deps);
}

/**
 * Attaches a hostname to the redirect Worker as a Workers Custom
 * Domain, with the operator's own Cloudflare token. Existing address
 * records block the attach unless `--replace-records`, which saves
 * them first and puts them back if the attach fails.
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
  const slingshot =
    values['verification-host'] === true
      ? null
      : slingshotFromEnv(deps, values['api-url']);

  if (slingshot !== null && (await slingshot.getDomain(host)) === null) {
    deps.err(
      `${host} is not a Slingshot domain. Create it first, or pass --verification-host for the verify hostname.`,
    );
    return EXIT.problems;
  }

  const zone = await cloudflare.findZone(host);
  if (zone === null) {
    deps.err(`No Cloudflare zone for ${host} in this account.`);
    return EXIT.problems;
  }
  const ctx: AttachContext = { hostname: host, zone, cloudflare, archive, deps, dryRun };
  const runFollowUps = async () => {
    for (const followUp of followUps) await followUp.run(ctx);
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
    for (const record of records) deps.err(`  ${describe(record)}`);
    deps.err(
      `This is the cutover step for ${host}. Run verify --via first, then rerun with --replace-records.`,
    );
    return EXIT.problems;
  }

  if (dryRun) {
    for (const record of records) deps.out(`Would delete ${describe(record)}`);
    deps.out(
      `Would attach ${host} to ${REDIRECT_WORKER} (zone ${zone.name}).`,
    );
    return runFollowUps();
  }

  let file: string | null = null;
  if (records.length > 0) {
    file = await archive.writeJson([host, RECORDS_FILE], {
      version: 1,
      hostname: host,
      zone,
      savedAt: deps.now().toISOString(),
      records: records.map((r) => r.raw),
    });
  }

  const deleted: DnsRecord[] = [];
  let stage = 'Attach';
  try {
    stage = 'Delete';
    for (const record of records) {
      await cloudflare.deleteDnsRecord(zone.id, record.id);
      deleted.push(record);
    }
    stage = 'Attach';
    await cloudflare.attachWorkerDomain({
      hostname: host,
      zoneId: zone.id,
      zoneName: zone.name,
    });
  } catch (error) {
    const reason = `${stage} failed: ${(error as Error).message}`;
    if (file === null) {
      deps.err(reason);
      return EXIT.problems;
    }
    // the records go back, so the hostname still reaches short.io
    let restored = 0;
    let restoreError: Error | null = null;
    for (const record of deleted) {
      try {
        await cloudflare.createDnsRecord(zone.id, {
          type: record.type,
          name: record.name,
          content: record.content,
          ttl: record.ttl,
          proxied: record.proxied,
        });
        restored += 1;
      } catch (failure) {
        restoreError ??= failure as Error;
      }
    }
    if (restoreError === null) {
      deps.err(
        `${reason}. Restored ${restored} DNS ${plural(restored, 'record', 'records')} from ${file}.`,
      );
    } else {
      deps.err(`${reason}.`);
      deps.err(
        `Restore failed: ${restoreError.message}. Restore the records in ${file} in the Cloudflare dashboard now.`,
      );
    }
    return EXIT.problems;
  }

  deps.out(
    `Attached ${host} to ${REDIRECT_WORKER} (zone ${zone.name}).` +
      (file === null
        ? ''
        : ` Rollback: delete the Custom Domain and restore the records in ${file}.`),
  );
  return runFollowUps();
}
