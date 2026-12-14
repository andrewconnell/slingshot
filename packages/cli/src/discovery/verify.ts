import { agentRecords } from '@andrewconnell/slingshot-core/discovery';
import { EXIT, parseApiOrigin, plural, readSetting, UsageError } from '../config.ts';
import type { Deps } from '../deps.ts';
import { adminHostnameOf, checkDocuments } from './documents.ts';
import { checkAgentRecord, resolveDoh } from './dns.ts';

/**
 * Checks what an agent finds for one shortlink domain: its three
 * DNS records over DoH, with DNSSEC, then every document they name.
 * Any failed check exits 1.
 */
export async function verifyDiscovery(
  deps: Deps,
  hostname: string,
  apiUrlFlag: string | undefined,
): Promise<number> {
  const origin = parseApiOrigin(
    readSetting(deps, apiUrlFlag, 'SLINGSHOT_API_URL', 'api-url'),
  );
  const admin = adminHostnameOf(origin);
  if (admin === null) {
    throw new UsageError(
      '--discovery needs the https admin origin in --api-url or SLINGSHOT_API_URL.',
    );
  }
  let total = 0;
  let failures = 0;
  const report = (ok: boolean, label: string, detail: string) => {
    total += 1;
    if (!ok) failures += 1;
    deps.out(`${ok ? 'PASS' : 'FAIL'} ${label}: ${detail}`);
  };
  for (const record of agentRecords(hostname, admin)) {
    const result = checkAgentRecord(
      await resolveDoh(deps, record.name, record.type),
      record,
    );
    report(result.ok, `${record.type} ${record.name}`, result.detail);
  }
  for (const check of await checkDocuments(deps, hostname, admin)) {
    report(check.ok, `GET ${check.url}`, check.detail);
  }
  deps.out(
    `${hostname}: ${total} ${plural(total, 'check', 'checks')}, ${failures} ${plural(failures, 'failure', 'failures')}.`,
  );
  return failures === 0 ? EXIT.ok : EXIT.problems;
}
