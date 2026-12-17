import {
  agentRecords,
  agentRecordValue,
  type AgentRecord,
} from '@andrewconnell/slingshot-core/discovery';
import {
  CloudflareError,
  type DnsRecord,
  type NewDnsRecord,
} from '../cloudflare/client.ts';
import {
  describeRecord,
  errorSentence,
  RATE_LIMITED,
  RUN_AGAIN_LATER,
} from '../cloudflare/messages.ts';
// types only: domain-attach.ts imports this module's follow-up
import type { AttachContext, AttachFollowUp } from '../commands/domain-attach.ts';
import { EXIT, plural } from '../config.ts';
import type { Deps } from '../deps.ts';
import { RateLimitedError } from '../http.ts';
import { printable, sameAgentRecord } from './dns.ts';
import { adminHostnameOf, checkDocuments, type DocumentCheck } from './documents.ts';

export const AGENT_RECORD_TTL = 3600;
// about two minutes, for a new Custom Domain's certificate
export const DOCUMENT_ATTEMPTS = 12;
export const DOCUMENT_RETRY_MS = 10000;

const COMMENT = 'Slingshot agent discovery';

/** The Cloudflare create body for a record: SVCB as `data`, TXT quoted. */
function newRecord(record: AgentRecord): NewDnsRecord {
  const base = {
    type: record.type,
    name: record.name,
    ttl: AGENT_RECORD_TTL,
    proxied: false,
    comment: COMMENT,
  };
  if (record.type === 'TXT') return { ...base, content: `"${record.text}"` };
  return {
    ...base,
    data: {
      priority: record.priority,
      target: `${record.target}.`,
      value: record.value,
    },
  };
}

/**
 * Warns when the zone's DNSSEC is not active or Cloudflare refuses
 * the read. Never blocks: the records are still written. Any other
 * failure ends the run like every other Cloudflare call.
 */
async function warnDnssec(ctx: AttachContext): Promise<void> {
  const { cloudflare, zone, deps, hostname } = ctx;
  try {
    const status = await cloudflare.getDnssecStatus(zone.id);
    if (status !== 'active') {
      deps.err(
        `DNSSEC is ${printable(status)} on zone ${zone.name}. Agents treat DNS-AID records as unvalidated without it: enable DNSSEC in the Cloudflare dashboard (DNS > Settings), then run slingshot verify --domain ${hostname} --discovery.`,
      );
    }
  } catch (error) {
    if (!(error instanceof CloudflareError)) throw error;
    deps.err(
      `Could not read the DNSSEC status of zone ${zone.name}: ${printable(errorSentence(error))}`,
    );
  }
}

/**
 * The documents still failing after up to `DOCUMENT_ATTEMPTS` checks.
 * Says once on stderr that it waits, when the first check fails.
 */
async function documentFailures(
  deps: Deps,
  hostname: string,
  adminHostname: string,
): Promise<DocumentCheck[]> {
  let failed: DocumentCheck[] = [];
  for (let attempt = 1; attempt <= DOCUMENT_ATTEMPTS; attempt += 1) {
    if (attempt === 2) {
      deps.err(
        `Waiting up to 2 minutes for the agent discovery documents of ${hostname} to answer 200.`,
      );
    }
    if (attempt > 1) await deps.sleep(DOCUMENT_RETRY_MS);
    const checks = await checkDocuments(deps, hostname, adminHostname);
    failed = checks.filter((check) => !check.ok);
    if (failed.length === 0) break;
  }
  return failed;
}

/** What the zone holds at the three names: missing records and conflicts. */
async function listAgentRecords(
  ctx: AttachContext,
  records: AgentRecord[],
): Promise<{ missing: AgentRecord[]; conflicts: DnsRecord[] }> {
  const missing: AgentRecord[] = [];
  const conflicts: DnsRecord[] = [];
  for (const record of records) {
    const existing = await ctx.cloudflare.listDnsRecords(ctx.zone.id, record.name);
    if (existing.length === 0) missing.push(record);
    conflicts.push(
      ...existing.filter((r) => !sameAgentRecord(r.type, r.content, record)),
    );
  }
  return { missing, conflicts };
}

function refuseConflicts(deps: Deps, host: string, conflicts: DnsRecord[]): number {
  deps.err(
    `${conflicts.length} DNS ${plural(conflicts.length, 'record conflicts', 'records conflict')} with the agent discovery records for ${host}:`,
  );
  for (const record of conflicts) deps.err(`  ${printable(describeRecord(record))}`);
  deps.err(
    `Fix or delete them in the Cloudflare dashboard, then run slingshot domain attach ${host} again.`,
  );
  return EXIT.problems;
}

/**
 * Writes the DNS-AID `_agents` records for an attached hostname with
 * the operator's Cloudflare token. A foreign record at one of the
 * names writes nothing; records already equal are left alone; the
 * missing ones are created only after every document they name
 * answers 200, and the names are listed again after that wait.
 */
async function writeAgentRecords(ctx: AttachContext): Promise<number> {
  if (ctx.verificationHost) return EXIT.ok;
  const { cloudflare, zone, deps, hostname: host } = ctx;
  const admin = adminHostnameOf(ctx.adminOrigin);
  if (admin === null) {
    deps.err(
      'Agent discovery records need the https admin origin in --api-url or SLINGSHOT_API_URL.',
    );
    return EXIT.problems;
  }

  await warnDnssec(ctx);

  const records = agentRecords(host, admin);
  const published = () =>
    deps.out(`Agent discovery records for ${host} are already published.`);
  const before = await listAgentRecords(ctx, records);
  if (before.conflicts.length > 0) return refuseConflicts(deps, host, before.conflicts);
  if (before.missing.length === 0) {
    published();
    return EXIT.ok;
  }

  const line = (record: AgentRecord) =>
    `${record.type} ${record.name} → ${agentRecordValue(record)}`;
  if (ctx.dryRun) {
    for (const record of before.missing) deps.out(`Would create ${line(record)}`);
    return EXIT.ok;
  }

  // never advertise a document that does not answer
  const failed = await documentFailures(deps, host, admin);
  if (failed.length > 0) {
    deps.err(
      `Agent discovery records for ${host} were not published, because these documents do not answer 200:`,
    );
    // checkDocuments returns url and detail printable already
    for (const check of failed) deps.err(`  ${check.url}: ${check.detail}`);
    deps.err(`Run slingshot domain attach ${host} again once they do.`);
    return EXIT.problems;
  }

  // list again: the wait can take minutes, and a record added
  // meanwhile is refused or skipped like one found before it
  const { missing, conflicts } = await listAgentRecords(ctx, records);
  if (conflicts.length > 0) return refuseConflicts(deps, host, conflicts);
  if (missing.length === 0) {
    published();
    return EXIT.ok;
  }

  let created = 0;
  const done = () =>
    `Created ${created} of ${missing.length} agent discovery ${plural(missing.length, 'record', 'records')}.`;
  for (const record of missing) {
    try {
      await cloudflare.createDnsRecord(zone.id, newRecord(record));
    } catch (error) {
      if (error instanceof RateLimitedError) {
        deps.err(`${RATE_LIMITED} ${done()} ${RUN_AGAIN_LATER}`);
        return EXIT.rateLimited;
      }
      deps.err(
        `${done()} ${printable(errorSentence(error))} Run slingshot domain attach ${host} again to finish.`,
      );
      return EXIT.problems;
    }
    created += 1;
    deps.out(`Created ${line(record)}`);
  }
  deps.out(`Check them with: slingshot verify --domain ${host} --discovery`);
  return EXIT.ok;
}

export const AGENT_RECORDS_FOLLOW_UP: AttachFollowUp = {
  name: 'agent-discovery-records',
  run: writeAgentRecords,
};
