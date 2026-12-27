import { Archive } from '../archive.ts';
import {
  archiveDir,
  EXIT,
  parseHostnameArg,
  parseOptions,
  plural,
} from '../config.ts';
import type { Deps } from '../deps.ts';
import { isObj } from '../json.ts';
import { buildInventory, type InventoryInput } from '../inventory/analyze.ts';
import { noShortioDomain, shortioFromEnv } from '../shortio/client.ts';
import { parseShortioDomain, TRACKING_WARNING } from '../shortio/types.ts';

/** Links between two progress lines; each link takes two requests. */
const PROGRESS_EVERY = 100;

/**
 * Read-only: archives short.io's own answers, then reports every slug
 * the routing rules would misread and every feature Slingshot lacks.
 * Progress goes to stderr, so stdout holds only the report.
 */
export async function inventory(args: string[], deps: Deps): Promise<number> {
  const { values } = parseOptions(args, {
    domain: { type: 'string', multiple: true },
    'archive-dir': { type: 'string' },
  });
  const wanted = (values.domain ?? []).map(parseHostnameArg);
  const shortio = shortioFromEnv(deps);
  const archive = new Archive(archiveDir(deps, values['archive-dir']));

  const listed = await shortio.listDomains();
  await archive.writeJson(['shortio-domains.json'], listed.raw);
  for (const host of wanted) {
    if (!listed.domains.some((d) => d.hostname === host)) {
      throw noShortioDomain(host, listed.unparsed);
    }
  }
  const chosen =
    wanted.length === 0
      ? listed.domains
      : listed.domains.filter((d) => wanted.includes(d.hostname));

  const input: InventoryInput[] = [];
  for (const domain of chosen) {
    deps.err(`${domain.hostname}: listing links`);
    const { raw, links, unparsed } = await shortio.listLinks(domain.id);
    await archive.writeJson([domain.hostname, 'shortio-links.json'], raw);
    deps.err(
      `${domain.hostname}: ${links.length} ${plural(links.length, 'link', 'links')}, checking targeting`,
    );
    const targeting: InventoryInput['targeting'] = new Map();
    const stored: Record<string, { countries: unknown[]; regions: unknown[] }> =
      {};
    let done = 0;
    for (const link of links) {
      const found = await shortio.targeting(link.idString);
      targeting.set(link.idString, found);
      stored[link.idString] = found;
      done += 1;
      if (done % PROGRESS_EVERY === 0 && done < links.length) {
        deps.err(`${domain.hostname}: ${done} of ${links.length} links checked`);
      }
    }
    await archive.writeJson([domain.hostname, 'shortio-targeting.json'], stored);
    input.push({ domain, links, unparsed, targeting });
  }

  const unparsedDomains = listed.raw
    .filter((item) => parseShortioDomain(item) === null)
    .map((item) => ({
      shortioId: isObj(item) && typeof item.id === 'number' ? item.id : null,
      hostname:
        isObj(item) && typeof item.hostname === 'string' ? item.hostname : null,
    }));
  const report = buildInventory(input, deps.now(), unparsedDomains);
  const file = await archive.writeJson(['inventory.json'], report);

  let problems = listed.unparsed > 0;
  if (listed.unparsed > 0) {
    deps.out(
      `${listed.unparsed} ${plural(listed.unparsed, 'domain', 'domains')} could not be parsed.`,
    );
  }
  for (const domain of report.domains) {
    deps.out(
      `${domain.hostname}: ${domain.links} ${plural(domain.links, 'link', 'links')}, ${domain.findings.length} with findings`,
    );
    if (domain.domainFeatures.length > 0) {
      deps.out(`  domain features: ${domain.domainFeatures.join(', ')}`);
    }
    if (domain.domainFeatures.includes('domain-tracking-integration')) {
      deps.out(`  ${TRACKING_WARNING}`);
    }
    for (const [a, b] of domain.trailingSlashTwins) {
      deps.out(`  twins: ${a} and ${b}`);
    }
    if (domain.unparsed > 0) {
      deps.out(
        `  ${domain.unparsed} ${plural(domain.unparsed, 'link', 'links')} could not be parsed.`,
      );
    }
    for (const finding of domain.findings) {
      const what = [...finding.slugFindings, ...finding.features].join(', ');
      const route =
        finding.routesAs === null ? '' : ` → routes as ${finding.routesAs}`;
      deps.out(
        `  ${finding.slug ?? '(no slug)'}  ${finding.idString}  ${what}${route}`,
      );
    }
    problems ||=
      domain.domainFeatures.length > 0 ||
      domain.trailingSlashTwins.length > 0 ||
      domain.unparsed > 0 ||
      domain.findings.length > 0;
  }
  deps.out(`Inventory written to ${file}.`);
  return problems ? EXIT.problems : EXIT.ok;
}
