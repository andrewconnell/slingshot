import {
  ADMIN_PATHS,
  AI_CATALOG_PATHS,
} from '@andrewconnell/slingshot-core/discovery';
import { parseHostnameArg } from '../config.ts';
import type { Deps } from '../deps.ts';
import { isObj } from '../json.ts';
import { discardBody, probeRequest, requestFailure } from '../probe.ts';
import { printable } from './dns.ts';

export interface DocumentCheck {
  url: string;
  ok: boolean;
  detail: string;
}

/**
 * The hostname of an admin origin, only when it is exactly
 * `https://<hostname>` with no port and the hostname is a real one.
 */
export function adminHostnameOf(origin: string | null): string | null {
  const match = origin === null ? null : /^https:\/\/([^/:]+)$/.exec(origin);
  if (match === null) return null;
  try {
    return parseHostnameArg(match[1] as string);
  } catch {
    return null;
  }
}

/** The entry URLs of a catalog, or why it failed. */
function entryUrls(
  json: unknown,
  adminHostname: string,
): { urls: string[] } | { detail: string } {
  const entries = isObj(json) ? json.entries : undefined;
  if (!Array.isArray(entries) || entries.length === 0) {
    return { detail: 'lists no entries' };
  }
  const urls: string[] = [];
  for (const entry of entries) {
    // an entry may carry its data inline instead of a url
    if (!isObj(entry) || typeof entry.url !== 'string') continue;
    if (!entry.url.startsWith(`https://${adminHostname}/`)) {
      return {
        detail: `entry ${printable(entry.url)} is not on ${adminHostname}`,
      };
    }
    urls.push(entry.url);
  }
  return { urls };
}

/**
 * GETs the documents the agent DNS records name: the AI catalog on
 * the shortlink domain and on the admin host, the admin host's MCP
 * server card, then every URL the catalogs list, each once. A catalog
 * that fails contributes no URLs.
 */
export async function checkDocuments(
  deps: Deps,
  hostname: string,
  adminHostname: string,
): Promise<DocumentCheck[]> {
  const catalogPath = AI_CATALOG_PATHS[0];
  const catalogs = [
    `https://${hostname}${catalogPath}`,
    `https://${adminHostname}${catalogPath}`,
  ];
  const queue = [
    ...catalogs,
    `https://${adminHostname}${ADMIN_PATHS.mcpServerCard}`,
  ];
  const checks: DocumentCheck[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < queue.length; i += 1) {
    const url = queue[i] as string;
    if (seen.has(url)) continue;
    seen.add(url);
    // an entry URL comes from a fetched catalog
    const check = (ok: boolean, detail: string) =>
      checks.push({ url: printable(url), ok, detail });
    const res = await probeRequest(deps, url);
    if (!(res instanceof Response)) {
      check(false, res.error);
      continue;
    }
    if (res.status !== 200) {
      await discardBody(res);
      check(false, `answered ${res.status}`);
      continue;
    }
    if (!catalogs.includes(url)) {
      await discardBody(res);
      check(true, '200');
      continue;
    }
    let text: string;
    try {
      text = await res.text();
    } catch (error) {
      check(false, requestFailure(error));
      continue;
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      check(false, 'not JSON');
      continue;
    }
    const found = entryUrls(json, adminHostname);
    if ('detail' in found) {
      check(false, found.detail);
      continue;
    }
    check(true, '200');
    queue.push(...found.urls);
  }
  return checks;
}
