import { env } from 'cloudflare:workers';
import { kvLinkKey, SLUG_ALPHABET } from '@andrewconnell/slingshot-core';
import { describe, expect, it } from 'vitest';
import type { CreatePlanItem, PlanItem, UpdatePlanItem } from '../src/bulk/schemas';
import { applyBulk, dryRunBulk, planDigest, storePlan } from '../src/bulk/service';
import { createLink } from '../src/links/write';
import {
  callApi,
  collectingCtx,
  createDomainViaApi,
  createLinkViaApi,
  newAccount,
} from './helpers/api';
import { mockFetch } from './helpers/fetch-mock';

const DEST = 'https://www.example.com/post';
const CSV = { kind: 'csv' } as const;

// An account with one domain.
async function setup() {
  const account = await newAccount();
  const host = await createDomainViaApi(account.token);
  return { ...account, host };
}

// A create item for row on host, with no template and no OpenGraph
// fetch unless extra says otherwise.
function createItem(
  host: string,
  row: number,
  slug: string | undefined,
  extra: Partial<CreatePlanItem['input']> = {},
): CreatePlanItem {
  return {
    create: true,
    row,
    shortUrl: slug === undefined ? null : `https://${host}/${slug}`,
    input: {
      domain: host,
      ...(slug === undefined ? {} : { slug }),
      destination: DEST,
      template: null,
      openGraph: 'skip',
      ...extra,
    },
  };
}

// A link on host through the API, and the update item that retitles it.
async function updateItem(token: string, host: string, row?: number): Promise<UpdatePlanItem> {
  const link = await createLinkViaApi(token, {
    domain: host,
    destination: DEST,
    openGraph: 'skip',
  });
  return {
    id: link.id,
    updatedAt: link.updatedAt,
    shortUrl: link.shortUrl,
    input: { title: 'Changed' },
    ...(row === undefined ? {} : { row }),
  };
}

// Stores items as a CSV plan and confirms it, awaiting every background
// task the confirm scheduled.
async function storeAndApply(accountId: string, items: PlanItem[]) {
  const { ctx, settle } = collectingCtx(accountId);
  const { planId, digest } = await storePlan(ctx, CSV, {}, items);
  const result = await applyBulk(ctx, planId, digest);
  await settle();
  return { planId, result };
}

async function changeLogOf(linkId: string) {
  const { results } = await env.DB.prepare(
    'SELECT action, batch_id FROM change_log WHERE link_id = ? ORDER BY created_at',
  )
    .bind(linkId)
    .all<{ action: string; batch_id: string | null }>();
  return results;
}

describe('storePlan', () => {
  it('stores the CSV operation, an empty filter and the items as given', async () => {
    const { accountId, host } = await setup();
    const { ctx } = collectingCtx(accountId);
    const items: PlanItem[] = [createItem(host, 2, 'New-1')];
    const stored = await storePlan(ctx, CSV, {}, items);
    expect(stored.digest).toBe(await planDigest(accountId, CSV, items));
    expect(Date.parse(stored.expiresAt) - ctx.now.getTime()).toBe(900000);
    const row = await env.DB.prepare(
      `SELECT operation_json, filter_json, items_json, digest, expires_at
       FROM bulk_plan WHERE id = ? AND account_id = ?`,
    )
      .bind(stored.planId, accountId)
      .first<Record<string, string>>();
    expect(row).toEqual({
      operation_json: '{"kind":"csv"}',
      filter_json: '{}',
      items_json: JSON.stringify(items),
      digest: stored.digest,
      expires_at: stored.expiresAt,
    });
  });
});

describe('planDigest', () => {
  it('hashes a CSV plan with the same formula', async () => {
    const items: PlanItem[] = [
      createItem('links.example.com', 2, 'New-1'),
      {
        id: 'link-1',
        updatedAt: '2026-12-13T00:00:00.000Z',
        shortUrl: 'https://links.example.com/a',
        input: { title: 'T' },
        row: 3,
      },
    ];
    const bytes = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(
        JSON.stringify({ v: 1, accountId: 'acct-1', operation: CSV, items }),
      ),
    );
    const hex = [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
    expect(await planDigest('acct-1', CSV, items)).toBe(hex);
  });

  it('hashes a filter plan exactly as before create items existed', async () => {
    // the value ADR 0020's formula gives for this input before #7:
    // filter plans stored then must still confirm
    const digest = await planDigest('acct-1', { kind: 'addTag', tag: 'b' }, [
      {
        id: 'link-1',
        updatedAt: '2026-12-13T00:00:00.000Z',
        shortUrl: 'https://links.example.com/a',
        input: { tags: ['a', 'b'] },
      },
    ]);
    expect(digest).toBe('1c9565f472fa40bb1832799e56893a60bb83b22fdd916cfd035fed7108b3fd45');
  });
});

describe('applyBulk with create items', () => {
  it('creates the link, logged under the plan id, and reports its row', async () => {
    const { accountId, token, host } = await setup();
    const { planId, result } = await storeAndApply(accountId, [
      createItem(host, 2, 'New-1', { tags: ['x'] }),
    ]);
    expect(result.refused).toEqual([]);
    expect(result.applied).toEqual([
      { linkId: expect.any(String), shortUrl: `https://${host}/New-1`, row: 2 },
    ]);
    const linkId = result.applied[0]!.linkId;
    const res = await callApi(token, 'GET', `/links/${linkId}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      slug: 'New-1',
      domain: host,
      destination: DEST,
      tags: ['x'],
      source: 'created',
    });
    expect(await changeLogOf(linkId)).toEqual([{ action: 'create', batch_id: planId }]);
    expect(await env.LINKS.get(kvLinkKey(host, 'New-1'))).not.toBeNull();
  });

  it('refuses a create whose slug was taken after the dry run and applies the rest', async () => {
    const { accountId, token, host } = await setup();
    const items = [createItem(host, 2, 'New-1'), createItem(host, 3, 'New-2')];
    const { ctx, settle } = collectingCtx(accountId);
    const { planId, digest } = await storePlan(ctx, CSV, {}, items);
    const other = await createLinkViaApi(token, {
      domain: host,
      slug: 'New-1',
      destination: 'https://www.example.com/other',
      openGraph: 'skip',
    });
    const result = await applyBulk(ctx, planId, digest);
    await settle();
    expect(result.refused).toEqual([
      {
        linkId: null,
        shortUrl: `https://${host}/New-1`,
        row: 2,
        code: 'slug_taken',
        message: `New-1 is already a link on ${host}.`,
      },
    ]);
    expect(result.applied).toEqual([
      { linkId: expect.any(String), shortUrl: `https://${host}/New-2`, row: 3 },
    ]);
    // the other writer's link is untouched
    expect((await callApi(token, 'GET', `/links/${other.id}`)).body.destination).toBe(
      'https://www.example.com/other',
    );
  });

  it('refuses a random-slug create on a domain of another account, keeping its row', async () => {
    const { accountId } = await setup();
    const foreign = await setup();
    const { result } = await storeAndApply(accountId, [createItem(foreign.host, 7, undefined)]);
    expect(result.applied).toEqual([]);
    expect(result.refused).toEqual([
      {
        linkId: null,
        shortUrl: null,
        row: 7,
        code: 'unknown_domain',
        message: 'No such domain in this account.',
      },
    ]);
  });

  it('picks a random slug at confirm for a create without one', async () => {
    const { accountId, token, host } = await setup();
    const { result } = await storeAndApply(accountId, [createItem(host, 2, undefined)]);
    expect(result.refused).toEqual([]);
    const [applied] = result.applied;
    const link = (await callApi(token, 'GET', `/links/${applied!.linkId}`)).body;
    expect(link.slug).toHaveLength(7);
    expect([...link.slug].every((c: string) => SLUG_ALPHABET.includes(c))).toBe(true);
    expect(applied).toEqual({ linkId: link.id, shortUrl: `https://${host}/${link.slug}`, row: 2 });
  });

  it('fetches OpenGraph for a create that asks for it', async () => {
    const net = mockFetch({
      [`GET ${DEST}`]: () =>
        new Response('<html><head><meta property="og:title" content="Hi"></head></html>', {
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        }),
    });
    const { accountId, token, host } = await setup();
    const { result } = await storeAndApply(accountId, [
      createItem(host, 2, 'New-1', { openGraph: 'fetch' }),
    ]);
    const link = (await callApi(token, 'GET', `/links/${result.applied[0]!.linkId}`)).body;
    expect(link.og.title).toBe('Hi');
    expect(net.unmatched).toEqual([]);
  });

  it('applies update and create items in plan order with their rows', async () => {
    const { accountId, token, host } = await setup();
    const first = await updateItem(token, host, 2);
    const last = await updateItem(token, host, 4);
    const { planId, result } = await storeAndApply(accountId, [
      first,
      createItem(host, 3, 'New-1'),
      last,
    ]);
    expect(result.refused).toEqual([]);
    expect(result.applied).toEqual([
      { linkId: first.id, shortUrl: first.shortUrl, row: 2 },
      { linkId: expect.any(String), shortUrl: `https://${host}/New-1`, row: 3 },
      { linkId: last.id, shortUrl: last.shortUrl, row: 4 },
    ]);
    for (const item of [first, last]) {
      expect((await callApi(token, 'GET', `/links/${item.id}`)).body.title).toBe('Changed');
      expect(await changeLogOf(item.id)).toEqual([
        { action: 'create', batch_id: null },
        { action: 'update', batch_id: planId },
      ]);
    }
  });

  it('keeps the row on a refused update', async () => {
    const { accountId, token, host } = await setup();
    const item = await updateItem(token, host, 5);
    await callApi(token, 'PATCH', `/links/${item.id}`, { title: 'Elsewhere' });
    const { result } = await storeAndApply(accountId, [item]);
    expect(result.applied).toEqual([]);
    expect(result.refused).toEqual([
      {
        linkId: item.id,
        shortUrl: item.shortUrl,
        row: 5,
        code: 'changed',
        message: 'The link changed after the dry run.',
      },
    ]);
  });
});

describe('filter plans', () => {
  it('report result rows without a row key', async () => {
    const { accountId, token, host } = await setup();
    const link = await createLinkViaApi(token, {
      domain: host,
      destination: DEST,
      openGraph: 'skip',
      tags: ['a'],
    });
    const { ctx, settle } = collectingCtx(accountId);
    const plan = await dryRunBulk(ctx, {
      filter: { tag: 'a' },
      operation: { kind: 'addTag', tag: 'b' },
    });
    // the stored items keep ADR 0020's key order, which the digest binds
    const stored = await env.DB.prepare('SELECT items_json FROM bulk_plan WHERE id = ?')
      .bind(plan.planId)
      .first<{ items_json: string }>();
    expect(stored!.items_json).toBe(
      `[{"id":"${link.id}","updatedAt":"${link.updatedAt}","shortUrl":"${link.shortUrl}","input":{"tags":["a","b"]}}]`,
    );
    const result = await applyBulk(ctx, plan.planId, plan.digest);
    await settle();
    expect(result.applied).toEqual([{ linkId: link.id, shortUrl: link.shortUrl }]);
    expect('row' in result.applied[0]!).toBe(false);
  });
});

describe('createLink options', () => {
  it('leaves batch_id NULL without options', async () => {
    const { accountId, host } = await setup();
    const { ctx, settle } = collectingCtx(accountId);
    const link = await createLink(ctx, {
      domain: host,
      destination: DEST,
      openGraph: 'skip',
      source: 'created',
    });
    await settle();
    expect(await changeLogOf(link.id)).toEqual([{ action: 'create', batch_id: null }]);
  });
});

describe('applyBulk duplicate guard', () => {
  it('refuses a random-slug create that matches a link made since, and applies the rest', async () => {
    const { accountId, token, host } = await setup();
    const link = await createLinkViaApi(token, {
      domain: host,
      destination: DEST,
      openGraph: 'skip',
    });
    const { result } = await storeAndApply(accountId, [
      createItem(host, 2, undefined),
      createItem(host, 3, 'New-1'),
    ]);
    expect(result.refused).toEqual([
      {
        linkId: null,
        shortUrl: null,
        row: 2,
        code: 'possible_duplicate',
        message: `${link.shortUrl} already has this destination and these UTM values. Remove the row, or give it a slug to create another link.`,
      },
    ]);
    expect(result.applied.map((a) => a.row)).toEqual([3]);
  });

  it('applies two identical random-slug creates of one plan', async () => {
    const { accountId, host } = await setup();
    const { result } = await storeAndApply(accountId, [
      createItem(host, 2, undefined),
      createItem(host, 3, undefined),
    ]);
    expect(result.refused).toEqual([]);
    expect(new Set(result.applied.map((a) => a.linkId)).size).toBe(2);
  });

  it('ignores a link an earlier row of the plan changed', async () => {
    const { accountId, token, host } = await setup();
    const link = await createLinkViaApi(token, {
      domain: host,
      destination: 'https://www.example.com/before',
      openGraph: 'skip',
    });
    const { result } = await storeAndApply(accountId, [
      {
        id: link.id,
        updatedAt: link.updatedAt,
        shortUrl: link.shortUrl,
        input: { destination: DEST, openGraph: 'skip' },
        row: 2,
      },
      createItem(host, 3, undefined),
    ]);
    expect(result.refused).toEqual([]);
    expect(result.applied.map((a) => a.row)).toEqual([2, 3]);
  });

  it('leaves no duplicate after a confirm that failed partway', async () => {
    const second = 'https://www.example.com/second';
    const net = mockFetch({
      [`GET ${second}`]: () =>
        new Response('<html></html>', { headers: { 'Content-Type': 'text/html' } }),
    });
    const { accountId, token, host } = await setup();
    const { ctx, settle } = collectingCtx(accountId);
    // a destination that is no URL makes createLink throw a TypeError:
    // a fault, not a refusal, so the confirm stops there
    const cut = await storePlan(ctx, CSV, {}, [
      createItem(host, 2, undefined),
      createItem(host, 3, undefined, { destination: 'not a url' }),
    ]);
    await expect(applyBulk(ctx, cut.planId, cut.digest)).rejects.toThrow(TypeError);
    await settle();

    const csv = `id,domain,slug,destination\n,${host},,${DEST}\n,${host},,${second}\n`;
    const again = await callApi(token, 'POST', '/bulk/csv/dry-run', { csv });
    expect(again.body.errors).toMatchObject([{ row: 2, code: 'possible_duplicate' }]);
    const confirm = await callApi(token, 'POST', `/bulk/${again.body.planId}/apply`, {
      digest: again.body.digest,
    });
    expect(confirm.body.refused).toEqual([]);
    const { results } = await env.DB.prepare(
      `SELECT l.destination FROM link l JOIN domain d ON d.id = l.domain_id
       WHERE d.account_id = ? ORDER BY l.destination`,
    )
      .bind(accountId)
      .all<{ destination: string }>();
    expect(results.map((r) => r.destination)).toEqual([DEST, second]);
    expect(net.unmatched).toEqual([]);
  });
});
