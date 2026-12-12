import { plural, readSecret, UsageError } from '../config.ts';
import type { Deps } from '../deps.ts';
import { HttpError, Pacer, fetchJson, type RetryPolicy } from '../http.ts';
import { isObj } from '../json.ts';
import {
  parseShortioDomain,
  parseShortioLink,
  type ShortioDomain,
  type ShortioLink,
} from './types.ts';

export const SHORTIO_API_ORIGIN = 'https://api.short.io';
export const SHORTIO_STATS_ORIGIN = 'https://statistics.short.io';

const DOMAIN_PAGE = 300;
const LINK_PAGE = 150;
const DEFAULT_STATS_INTERVAL_MS = 1100;

const LIST: RetryPolicy = { maxAttempts: 6, retryOn403: false };
const STATS: RetryPolicy = { maxAttempts: 6, retryOn403: true };

const UNEXPECTED_ANSWER = 'short.io sent an answer in an unexpected shape.';

export class ShortioClient {
  private readonly apiKey: string;
  private readonly deps: Deps;
  private readonly pacer: Pacer;

  constructor(opts: { apiKey: string; deps: Deps; statsIntervalMs?: number }) {
    this.apiKey = opts.apiKey;
    this.deps = opts.deps;
    this.pacer = new Pacer(
      opts.statsIntervalMs ?? DEFAULT_STATS_INTERVAL_MS,
      opts.deps,
    );
  }

  /** GET and parse; `what` names the request in an error message. */
  private async get(
    url: string,
    what: string,
    policy: RetryPolicy,
    pacer?: Pacer,
  ): Promise<unknown> {
    const init: RequestInit = {
      method: 'GET',
      headers: { authorization: this.apiKey, accept: 'application/json' },
    };
    let answer: { res: Response; body: unknown };
    try {
      answer = await fetchJson(this.deps, url, init, policy, pacer);
    } catch (error) {
      // a 5xx that outlasted its retries
      if (error instanceof HttpError && error.status >= 500) {
        throw new HttpError(
          error.status,
          `short.io answered ${error.status} for ${what}`,
        );
      }
      throw error;
    }
    if (!answer.res.ok) {
      throw new HttpError(
        answer.res.status,
        `short.io answered ${answer.res.status} for ${what}`,
      );
    }
    return answer.body;
  }

  async listDomains(): Promise<{
    raw: unknown[];
    domains: ShortioDomain[];
    unparsed: number;
  }> {
    const raw: unknown[] = [];
    const seen = new Set<unknown>();
    for (let offset = 0; ; offset += DOMAIN_PAGE) {
      const page = await this.get(
        `${SHORTIO_API_ORIGIN}/api/domains?limit=${DOMAIN_PAGE}&offset=${offset}`,
        'the domain list',
        LIST,
      );
      if (!Array.isArray(page)) throw new Error(UNEXPECTED_ANSWER);
      raw.push(...(page as unknown[]));
      const ids = new Set<unknown>(
        page.flatMap((item: unknown) =>
          isObj(item) && typeof item.id === 'number' ? [item.id] : [],
        ),
      );
      if (page.length === DOMAIN_PAGE && ids.size === 0) {
        throw new Error('short.io sent a full page of domains without ids.');
      }
      if ([...ids].some((id) => seen.has(id))) {
        throw new Error('short.io repeated a page of domains.');
      }
      for (const id of ids) seen.add(id);
      if (page.length < DOMAIN_PAGE) break;
    }
    const domains = raw.flatMap((item) => parseShortioDomain(item) ?? []);
    return { raw, domains, unparsed: raw.length - domains.length };
  }

  async listLinks(
    domainId: number,
  ): Promise<{ raw: unknown[]; links: ShortioLink[]; unparsed: number }> {
    const raw: unknown[] = [];
    const links: ShortioLink[] = [];
    const seen = new Set<string>();
    let token: string | null = null;
    do {
      const page: unknown = await this.get(
        `${SHORTIO_API_ORIGIN}/api/links?domain_id=${domainId}&limit=${LINK_PAGE}` +
          (token === null ? '' : `&pageToken=${encodeURIComponent(token)}`),
        `links of domain ${domainId}`,
        LIST,
      );
      if (!isObj(page) || !Array.isArray(page.links)) {
        throw new Error(UNEXPECTED_ANSWER);
      }
      // only an explicit null ends paging; a missing key could be a
      // truncated answer
      if (!('nextPageToken' in page)) {
        throw new Error('short.io sent a link page without nextPageToken.');
      }
      const next = page.nextPageToken;
      if (next !== null && typeof next !== 'string') {
        throw new Error(UNEXPECTED_ANSWER);
      }
      for (const item of page.links as unknown[]) {
        raw.push(item);
        const link = parseShortioLink(item);
        if (link !== null) links.push(link);
      }
      token = next;
      if (token !== null) {
        if (seen.has(token)) {
          throw new Error(
            `short.io repeated a page token for domain ${domainId}.`,
          );
        }
        seen.add(token);
      }
    } while (token !== null);
    return { raw, links, unparsed: raw.length - links.length };
  }

  async targeting(
    idString: string,
  ): Promise<{ countries: unknown[]; regions: unknown[] }> {
    const id = encodeURIComponent(idString);
    const what = `targeting of ${idString}`;
    const countries = await this.get(
      `${SHORTIO_API_ORIGIN}/link_country/${id}`,
      what,
      LIST,
    );
    const regions = await this.get(
      `${SHORTIO_API_ORIGIN}/link_region/${id}`,
      what,
      LIST,
    );
    if (!Array.isArray(countries) || !Array.isArray(regions)) {
      throw new Error(UNEXPECTED_ANSWER);
    }
    return { countries: countries as unknown[], regions: regions as unknown[] };
  }

  linkStats(idString: string): Promise<unknown> {
    return this.get(
      `${SHORTIO_STATS_ORIGIN}/statistics/link/${encodeURIComponent(idString)}?period=total&tz=UTC&clicksChartInterval=day`,
      `statistics of ${idString}`,
      STATS,
      this.pacer,
    );
  }
}

/** The exit-2 error for a hostname that short.io's domain list lacks. */
export function noShortioDomain(host: string, unparsed: number): UsageError {
  return new UsageError(
    unparsed > 0
      ? `${host} may be one of the ${unparsed} ${plural(unparsed, 'domain', 'domains')} that could not be parsed.`
      : `short.io has no domain ${host}.`,
  );
}

export function shortioFromEnv(
  deps: Deps,
  statsIntervalMs?: number,
): ShortioClient {
  return new ShortioClient({
    apiKey: readSecret(deps, 'SHORT_IO_API_KEY'),
    deps,
    statsIntervalMs,
  });
}
