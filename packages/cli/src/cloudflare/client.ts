import { readSecret, readSetting } from '../config.ts';
import type { Deps } from '../deps.ts';
import { HttpError, fetchJson, type RetryPolicy } from '../http.ts';
import { isObj } from '../json.ts';

export const CLOUDFLARE_API = 'https://api.cloudflare.com/client/v4';
export const REDIRECT_WORKER = 'slingshot-redirect';

const RETRY: RetryPolicy = { maxAttempts: 3, retryOn403: false };
// A record create whose response was lost would fail as a duplicate on
// a retry, so a POST retries only a 429, which Cloudflare did not
// process. Six attempts, like short.io, because a restore must land.
const RESTORE: RetryPolicy = {
  maxAttempts: 6,
  retryOn403: false,
  retryServer: false,
};
// The listing before a restore is a GET, safe to repeat, so it also
// rides out a 5xx or a dropped connection: giving up sends the
// operator to a manual restore mid-cutover.
const RESTORE_LIST: RetryPolicy = { maxAttempts: 6, retryOn403: false };

const UNEXPECTED_ANSWER = 'Cloudflare sent an answer in an unexpected shape.';

/**
 * A failed Cloudflare call. The message holds Cloudflare's own error
 * messages and nothing from the request: never the token or a header.
 */
export class CloudflareError extends Error {}

export interface DnsRecord {
  id: string;
  type: string;
  name: string;
  content: string;
  ttl: number;
  proxied: boolean;
  /** The record as Cloudflare sent it, for the archive. */
  raw: Record<string, unknown>;
}

export interface WorkerDomain {
  id: string;
  hostname: string;
  service: string;
}

export interface NewDnsRecord {
  type: string;
  name: string;
  /** Absent for a record given as `data`, such as SVCB. */
  content?: string;
  data?: { priority: number; target: string; value: string };
  ttl: number;
  proxied: boolean;
  comment?: string;
  tags?: string[];
  settings?: Record<string, unknown>;
}

export class CloudflareClient {
  private readonly token: string;
  private readonly accountId: string;
  private readonly deps: Deps;

  constructor(opts: { token: string; accountId: string; deps: Deps }) {
    this.token = opts.token;
    this.accountId = opts.accountId;
    this.deps = opts.deps;
  }

  /** The error for an answer, built from Cloudflare's `errors` list. */
  private errorFrom(status: number, body: unknown): CloudflareError {
    const errors = isObj(body) && Array.isArray(body.errors) ? body.errors : [];
    const messages = errors.flatMap((entry: unknown) =>
      isObj(entry) && typeof entry.message === 'string' && entry.message !== ''
        ? [entry.message]
        : [],
    );
    if (messages.length === 0) {
      return new CloudflareError(`Cloudflare answered ${status}.`);
    }
    // an error message could echo the request; the token never leaves
    return new CloudflareError(
      `Cloudflare: ${messages.join('; ').replaceAll(this.token, '[redacted]')}`,
    );
  }

  private async call(
    method: string,
    path: string,
    body?: unknown,
    policy: RetryPolicy = RETRY,
  ): Promise<{ result: unknown[] | Record<string, unknown>; total: unknown }> {
    const headers: Record<string, string> = {
      authorization: `Bearer ${this.token}`,
      accept: 'application/json',
    };
    const init: RequestInit = { method, headers };
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    let answer: { res: Response; body: unknown };
    try {
      answer = await fetchJson(this.deps, `${CLOUDFLARE_API}${path}`, init, policy);
    } catch (error) {
      // a 5xx that outlasted its retries is still a Cloudflare answer
      if (error instanceof HttpError && error.status >= 500) {
        throw this.errorFrom(error.status, error.body);
      }
      throw error;
    }
    const envelope = answer.body;
    if (
      !answer.res.ok ||
      !isObj(envelope) ||
      envelope.success !== true
    ) {
      throw this.errorFrom(answer.res.status, envelope);
    }
    const result = envelope.result;
    if (typeof result !== 'object' || result === null) {
      throw new CloudflareError(UNEXPECTED_ANSWER);
    }
    return {
      result: result as unknown[] | Record<string, unknown>,
      total: isObj(envelope.result_info) ? envelope.result_info.total_count : undefined,
    };
  }

  private async list(
    path: string,
    policy: RetryPolicy = RETRY,
  ): Promise<Record<string, unknown>[]> {
    const { result, total } = await this.call('GET', path, undefined, policy);
    if (!Array.isArray(result) || !result.every(isObj)) {
      throw new CloudflareError(UNEXPECTED_ANSWER);
    }
    if (typeof total === 'number' && total > result.length) {
      throw new CloudflareError(
        `Cloudflare listed ${result.length} of ${total} results. Refusing to act on a partial list.`,
      );
    }
    return result;
  }

  /**
   * The zone that holds `hostname`: the hostname itself, then each
   * parent that still has two labels, first match wins.
   */
  async findZone(
    hostname: string,
  ): Promise<{ id: string; name: string } | null> {
    const labels = hostname.split('.');
    for (let i = 0; i <= labels.length - 2; i += 1) {
      const candidate = labels.slice(i).join('.');
      const entries = await this.list(
        `/zones?name=${encodeURIComponent(candidate)}&account.id=${encodeURIComponent(this.accountId)}`,
      );
      for (const zone of entries) {
        if (typeof zone.id !== 'string' || typeof zone.name !== 'string') {
          throw new CloudflareError(UNEXPECTED_ANSWER);
        }
        // the query asked for this name in this account; check the answer
        const account = isObj(zone.account) ? zone.account.id : undefined;
        if (
          zone.name === candidate &&
          (typeof account !== 'string' || account === this.accountId)
        ) {
          return { id: zone.id, name: zone.name };
        }
      }
    }
    return null;
  }

  async listWorkerDomains(hostname: string): Promise<WorkerDomain[]> {
    const entries = await this.list(
      `/accounts/${encodeURIComponent(this.accountId)}/workers/domains?hostname=${encodeURIComponent(hostname)}`,
    );
    const domains = entries.map((entry) => {
      if (
        typeof entry.id !== 'string' ||
        typeof entry.hostname !== 'string' ||
        typeof entry.service !== 'string'
      ) {
        throw new CloudflareError(UNEXPECTED_ANSWER);
      }
      return { id: entry.id, hostname: entry.hostname, service: entry.service };
    });
    return domains.filter((d) => d.hostname === hostname);
  }

  /**
   * `patient` retries as long as a restore does, through a rate limit,
   * a 5xx or a network failure.
   */
  async listDnsRecords(
    zoneId: string,
    name: string,
    patient = false,
  ): Promise<DnsRecord[]> {
    const entries = await this.list(
      `/zones/${encodeURIComponent(zoneId)}/dns_records?name=${encodeURIComponent(name)}&per_page=100`,
      patient ? RESTORE_LIST : RETRY,
    );
    const records = entries.map((entry) => {
      if (
        typeof entry.id !== 'string' ||
        typeof entry.type !== 'string' ||
        typeof entry.name !== 'string' ||
        typeof entry.content !== 'string' ||
        typeof entry.ttl !== 'number'
      ) {
        throw new CloudflareError(UNEXPECTED_ANSWER);
      }
      return {
        id: entry.id,
        type: entry.type,
        name: entry.name,
        content: entry.content,
        ttl: entry.ttl,
        proxied: entry.proxied === true,
        raw: entry,
      };
    });
    return records.filter((r) => r.name === name);
  }

  async deleteDnsRecord(zoneId: string, id: string): Promise<void> {
    await this.call(
      'DELETE',
      `/zones/${encodeURIComponent(zoneId)}/dns_records/${encodeURIComponent(id)}`,
    );
  }

  async createDnsRecord(zoneId: string, record: NewDnsRecord): Promise<void> {
    await this.call(
      'POST',
      `/zones/${encodeURIComponent(zoneId)}/dns_records`,
      record,
      RESTORE,
    );
  }

  /** The zone's DNSSEC status: `active`, `pending`, `disabled`, … */
  async getDnssecStatus(zoneId: string): Promise<string> {
    const { result } = await this.call(
      'GET',
      `/zones/${encodeURIComponent(zoneId)}/dnssec`,
    );
    if (Array.isArray(result) || typeof result.status !== 'string') {
      throw new CloudflareError(UNEXPECTED_ANSWER);
    }
    return result.status;
  }

  async attachWorkerDomain(input: {
    hostname: string;
    zoneId: string;
    zoneName: string;
  }): Promise<{ id: string }> {
    const { result } = await this.call(
      'PUT',
      `/accounts/${encodeURIComponent(this.accountId)}/workers/domains`,
      {
        hostname: input.hostname,
        service: REDIRECT_WORKER,
        zone_id: input.zoneId,
        zone_name: input.zoneName,
        enabled: true,
        previews_enabled: false,
      },
    );
    if (Array.isArray(result) || typeof result.id !== 'string') {
      throw new CloudflareError(UNEXPECTED_ANSWER);
    }
    return { id: result.id };
  }
}

export function cloudflareFromEnv(
  deps: Deps,
  accountIdFlag: string | undefined,
): CloudflareClient {
  const token = readSecret(deps, 'CLOUDFLARE_API_TOKEN');
  const accountId = readSetting(
    deps,
    accountIdFlag,
    'CLOUDFLARE_ACCOUNT_ID',
    'account-id',
  );
  return new CloudflareClient({ token, accountId, deps });
}
