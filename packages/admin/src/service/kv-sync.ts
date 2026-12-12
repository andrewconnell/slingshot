import {
  domainRecordFromRow,
  findDomainRow,
  findLinkRow,
  kvDomainKey,
  kvLinkKey,
  LINK_KV_TTL_SECONDS,
  linkRecordFromRow,
  type DomainRecord,
  type DomainRow,
  type LinkRecord,
  type LinkRow,
} from '@andrewconnell/slingshot-core';
import type { ServiceContext } from './context';

// The only module that touches env.LINKS. D1 is the source of truth: a
// service commits its D1 batch, then awaits the KV write here, then
// (after an update or delete) schedules the delayed reconcile. None of
// these functions throws; a failure is logged with the id and reported
// as false, because the change is already committed.

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// The seam tests spy on, so no test waits for the real delays.
export const kvTiming = { sleep };

// KV allows one write per second per key, so the retry waits a little
// longer than that.
export const KV_RETRY_DELAY_MS = 1100;
// Long enough for a redirect Worker write-back that read D1 just before
// the change to land first; well inside the 30 s after the response.
export const KV_RECONCILE_DELAY_MS = 10000;

type LogIds = { linkId: string } | { domainId: string };

// One KV call, retried once after the spacing delay.
async function kvCall(call: () => Promise<unknown>, ids: LogIds): Promise<boolean> {
  try {
    await call();
    return true;
  } catch {
    // retried once below
  }
  await kvTiming.sleep(KV_RETRY_DELAY_MS);
  try {
    await call();
    return true;
  } catch {
    console.error('slingshot: kv sync failed', ids);
    return false;
  }
}

// The KV record of a row a service is about to commit. A null record
// means validation let through a row the redirect Worker would refuse:
// the request fails (500) instead of storing it.
export function servableLinkRecord(row: LinkRow): LinkRecord {
  const record = linkRecordFromRow(row);
  if (record === null) {
    throw new Error('slingshot: link row would be unservable');
  }
  return record;
}

export function servableDomainRecord(row: DomainRow): DomainRecord {
  const record = domainRecordFromRow(row);
  if (record === null) {
    throw new Error('slingshot: domain row would be unservable');
  }
  return record;
}

export async function syncLinkKv(
  env: Env,
  hostname: string,
  slug: string,
  row: LinkRow,
): Promise<boolean> {
  const record = linkRecordFromRow(row);
  if (record === null) {
    console.error('slingshot: unservable link row', { linkId: row.id });
    await removeLinkKv(env, hostname, slug, row.id);
    return false;
  }
  return kvCall(
    () =>
      env.LINKS.put(kvLinkKey(hostname, slug), JSON.stringify(record), {
        expirationTtl: LINK_KV_TTL_SECONDS,
      }),
    { linkId: row.id },
  );
}

export function removeLinkKv(
  env: Env,
  hostname: string,
  slug: string,
  linkId: string,
): Promise<boolean> {
  return kvCall(() => env.LINKS.delete(kvLinkKey(hostname, slug)), { linkId });
}

export async function syncDomainKv(env: Env, hostname: string, row: DomainRow): Promise<boolean> {
  const record = domainRecordFromRow(row);
  if (record === null) {
    console.error('slingshot: unservable domain row', { domainId: row.id });
    await removeDomainKv(env, hostname, row.id);
    return false;
  }
  return kvCall(
    () =>
      env.LINKS.put(kvDomainKey(hostname), JSON.stringify(record), {
        expirationTtl: LINK_KV_TTL_SECONDS,
      }),
    { domainId: row.id },
  );
}

export function removeDomainKv(env: Env, hostname: string, domainId: string): Promise<boolean> {
  return kvCall(() => env.LINKS.delete(kvDomainKey(hostname)), { domainId });
}

// Decision 20: after the delay, write every key from D1 (the queries the
// redirect Worker runs), undoing a late redirect write-back of the old
// row. Never reads KV, whose edge-cached value could hide a stale one.
export async function reconcileLinkKv(
  env: Env,
  linkId: string,
  keys: ReadonlyArray<{ hostname: string; slug: string }>,
): Promise<void> {
  await kvTiming.sleep(KV_RECONCILE_DELAY_MS);
  try {
    for (const { hostname, slug } of keys) {
      const row = await findLinkRow(env.DB, hostname, slug);
      if (row === null) {
        await removeLinkKv(env, hostname, slug, linkId);
      } else {
        await syncLinkKv(env, hostname, slug, row);
      }
    }
  } catch {
    // only D1 throws here: the KV functions never do
    console.error('slingshot: kv reconcile failed', { linkId });
  }
}

export async function reconcileDomainKv(
  env: Env,
  domainId: string,
  hostname: string,
): Promise<void> {
  await kvTiming.sleep(KV_RECONCILE_DELAY_MS);
  try {
    const row = await findDomainRow(env.DB, hostname);
    if (row === null) {
      await removeDomainKv(env, hostname, domainId);
    } else {
      await syncDomainKv(env, hostname, row);
    }
  } catch {
    // only D1 throws here: the KV functions never do
    console.error('slingshot: kv reconcile failed', { domainId });
  }
}

export function scheduleLinkReconcile(
  ctx: ServiceContext,
  linkId: string,
  keys: ReadonlyArray<{ hostname: string; slug: string }>,
): void {
  ctx.waitUntil(reconcileLinkKv(ctx.env, linkId, keys));
}

export function scheduleDomainReconcile(
  ctx: ServiceContext,
  domainId: string,
  hostname: string,
): void {
  ctx.waitUntil(reconcileDomainKv(ctx.env, domainId, hostname));
}
