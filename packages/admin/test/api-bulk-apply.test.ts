import { env } from 'cloudflare:workers';
import { kvLinkKey } from '@andrewconnell/slingshot-core';
import { describe, expect, it } from 'vitest';
import {
  callApi,
  createDomainViaApi,
  createLinkViaApi,
  newAccount,
  racingDb,
} from './helpers/api';
import { captureLogs } from './helpers/fetch-mock';
import { callTool } from './helpers/mcp';

const CHANGED = 'The link changed after the dry run.';
const GONE = 'The link was deleted after the dry run.';

// A link on host through the API, without an OpenGraph fetch.
async function linkOn(token: string, host: string, extra: Record<string, unknown> = {}) {
  return createLinkViaApi(token, {
    domain: host,
    destination: 'https://www.example.com/post',
    openGraph: 'skip',
    ...extra,
  });
}

// An account with one domain.
async function setup() {
  const account = await newAccount();
  const host = await createDomainViaApi(account.token);
  return { ...account, host };
}

// A dry run that must succeed; returns the plan.
// reason: tests read arbitrary JSON
async function dryRun(token: string, body: unknown): Promise<any> {
  const res = await callApi(token, 'POST', '/bulk/dry-run', body);
  if (res.status !== 200) {
    throw new Error(`dry run failed with ${res.status}: ${JSON.stringify(res.body)}`);
  }
  return res.body;
}

const ADD_B = { filter: { tag: 'a' }, operation: { kind: 'addTag', tag: 'b' } };

function apply(token: string, planId: string, body: unknown, envOverride?: Partial<Env>) {
  return callApi(token, 'POST', `/bulk/${planId}/apply`, body, envOverride);
}

async function get(token: string, id: string) {
  return (await callApi(token, 'GET', `/links/${id}`)).body;
}

async function updatesOf(linkId: string): Promise<Array<Record<string, unknown>>> {
  const { results } = await env.DB.prepare(
    "SELECT * FROM change_log WHERE link_id = ? AND action = 'update' ORDER BY created_at",
  )
    .bind(linkId)
    .all<Record<string, unknown>>();
  return results;
}

async function appliedAtOf(planId: string): Promise<string | null> {
  const row = await env.DB.prepare('SELECT applied_at FROM bulk_plan WHERE id = ?')
    .bind(planId)
    .first<{ applied_at: string | null }>();
  return row!.applied_at;
}

// An account with two links tagged a and one tagged a and b, and the
// addTag b plan over tag a.
async function twoChanges() {
  const account = await setup();
  const one = await linkOn(account.token, account.host, { tags: ['a'] });
  const two = await linkOn(account.token, account.host, { tags: ['a'] });
  const both = await linkOn(account.token, account.host, { tags: ['a', 'b'] });
  const plan = await dryRun(account.token, ADD_B);
  return { ...account, one, two, both, plan };
}

// A DB whose second batch() throws: the second row's write fails after
// the first row's committed.
function failingSecondBatch(): D1Database {
  let batches = 0;
  return {
    prepare: (query: string) => env.DB.prepare(query),
    batch: async (statements: D1PreparedStatement[]) => {
      batches++;
      if (batches === 2) {
        throw new Error('d1 down');
      }
      return env.DB.batch(statements);
    },
  } as unknown as D1Database;
}

describe('POST /bulk/{planId}/apply', () => {
  it('applies each change through updateLink, logged under the plan id', async () => {
    const { token, tokenId, one, two, both, plan } = await twoChanges();
    expect(plan.changes).toHaveLength(2);

    const res = await apply(token, plan.planId, { digest: plan.digest });

    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.body).toEqual({
      planId: plan.planId,
      applied: plan.changes.map((c: { linkId: string; shortUrl: string }) => ({
        linkId: c.linkId,
        shortUrl: c.shortUrl,
      })),
      refused: [],
    });
    expect(res.body.applied.map((a: { linkId: string }) => a.linkId).sort()).toEqual(
      [one.id, two.id].sort(),
    );
    for (const link of [one, two]) {
      expect((await get(token, link.id)).tags).toEqual(['a', 'b']);
      const updates = await updatesOf(link.id);
      expect(updates).toHaveLength(1);
      expect(updates[0]).toMatchObject({
        batch_id: plan.planId,
        actor_kind: 'api_token',
        actor_id: tokenId,
      });
    }
    expect(await updatesOf(both.id)).toHaveLength(0);
    expect(await appliedAtOf(plan.planId)).not.toBeNull();
  });

  it('the digest is the SHA-256 of the plan, computed independently', async () => {
    const { token, accountId, host } = await setup();
    const link = await linkOn(token, host, { tags: ['a'] });
    const plan = await dryRun(token, ADD_B);
    const operation = { kind: 'addTag', tag: 'b' };
    const items = [
      {
        id: link.id,
        updatedAt: link.updatedAt,
        shortUrl: link.shortUrl,
        input: { tags: ['a', 'b'] },
      },
    ];
    const bytes = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(JSON.stringify({ v: 1, accountId, operation, items })),
    );
    const hex = [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
    expect(plan.digest).toBe(hex);
  });

  it('moveDomain moves each link and its KV record', async () => {
    const { token, host } = await setup();
    const target = await createDomainViaApi(token);
    const link = await linkOn(token, host, { slug: 'Mv1' });
    expect(await env.LINKS.get(kvLinkKey(host, 'Mv1'))).not.toBeNull();
    const plan = await dryRun(token, {
      filter: { domain: host },
      operation: { kind: 'moveDomain', domain: target },
    });

    const res = await apply(token, plan.planId, { digest: plan.digest });

    expect(res.status).toBe(200);
    expect(res.body.applied).toEqual([{ linkId: link.id, shortUrl: link.shortUrl }]);
    const moved = await get(token, link.id);
    expect(moved.domain).toBe(target);
    expect(moved.slug).toBe('Mv1');
    expect(await env.LINKS.get(kvLinkKey(target, 'Mv1'))).not.toBeNull();
    expect(await env.LINKS.get(kvLinkKey(host, 'Mv1'))).toBeNull();
  });

  it('slugs that differ only in case are both moved', async () => {
    const { token, host } = await setup();
    const other = await createDomainViaApi(token);
    const target = await createDomainViaApi(token);
    const upper = await linkOn(token, host, { slug: 'X', tags: ['mv'] });
    const lower = await linkOn(token, other, { slug: 'x', tags: ['mv'] });
    const plan = await dryRun(token, {
      filter: { tag: 'mv' },
      operation: { kind: 'moveDomain', domain: target },
    });
    expect(plan.errors).toEqual([]);
    expect(plan.changes).toHaveLength(2);

    const res = await apply(token, plan.planId, { digest: plan.digest });

    expect(res.status).toBe(200);
    expect(res.body.refused).toEqual([]);
    expect(res.body.applied).toHaveLength(2);
    expect(await get(token, upper.id)).toMatchObject({ domain: target, slug: 'X' });
    expect(await get(token, lower.id)).toMatchObject({ domain: target, slug: 'x' });
  });

  it('a row refused for a loop leaves its slug free for a later row', async () => {
    const { token, host } = await setup();
    const other = await createDomainViaApi(token);
    const target = await createDomainViaApi(token);
    const mover = await linkOn(token, host, { slug: 's', tags: ['mv'] });
    // on the target it would point at itself
    const looper = await linkOn(token, other, {
      slug: 's',
      tags: ['mv'],
      destination: `https://${target}/s`,
    });
    // the dry run reads newest first: the looper first, then the mover
    await env.DB.prepare("UPDATE link SET created_at = '2020-01-01T00:00:00.000Z' WHERE id = ?")
      .bind(mover.id)
      .run();
    const plan = await dryRun(token, {
      filter: { tag: 'mv' },
      operation: { kind: 'moveDomain', domain: target },
    });
    expect(plan.errors.map((e: { linkId: string; code: string }) => [e.linkId, e.code])).toEqual([
      [looper.id, 'destination_loops'],
    ]);
    expect(plan.changes.map((c: { linkId: string }) => c.linkId)).toEqual([mover.id]);

    const res = await apply(token, plan.planId, { digest: plan.digest });

    expect(res.status).toBe(200);
    expect(res.body.applied).toEqual([{ linkId: mover.id, shortUrl: mover.shortUrl }]);
    expect(await get(token, mover.id)).toMatchObject({ domain: target, slug: 's' });
    expect(await get(token, looper.id)).toMatchObject({ domain: other, slug: 's' });
  });

  it('a row changed after the dry run is refused', async () => {
    const { token, one, two, plan } = await twoChanges();
    const patched = await callApi(token, 'PATCH', `/links/${one.id}`, { title: 'edited' });
    expect(patched.status).toBe(200);

    const res = await apply(token, plan.planId, { digest: plan.digest });

    expect(res.status).toBe(200);
    expect(res.body.applied).toEqual([{ linkId: two.id, shortUrl: two.shortUrl }]);
    expect(res.body.refused).toEqual([
      { linkId: one.id, shortUrl: one.shortUrl, code: 'changed', message: CHANGED },
    ]);
    // left exactly as the other writer left it
    expect(await get(token, one.id)).toEqual(patched.body);
    expect((await updatesOf(one.id)).map((u) => u.batch_id)).toEqual([null]);
    expect((await get(token, two.id)).tags).toEqual(['a', 'b']);
    expect((await updatesOf(two.id)).map((u) => u.batch_id)).toEqual([plan.planId]);
  });

  it('a deleted row is gone', async () => {
    const { token, one, two, plan } = await twoChanges();
    expect((await callApi(token, 'DELETE', `/links/${one.id}`)).status).toBe(204);

    const res = await apply(token, plan.planId, { digest: plan.digest });

    expect(res.status).toBe(200);
    expect(res.body.applied).toEqual([{ linkId: two.id, shortUrl: two.shortUrl }]);
    expect(res.body.refused).toEqual([
      { linkId: one.id, shortUrl: one.shortUrl, code: 'gone', message: GONE },
    ]);
    expect((await callApi(token, 'GET', `/links/${one.id}`)).status).toBe(404);
    expect((await updatesOf(two.id)).map((u) => u.batch_id)).toEqual([plan.planId]);
  });

  it('a change landing inside updateLink is refused as changed', async () => {
    const { token, plan } = await twoChanges();
    const [first, second] = plan.changes;
    // lands between updateLink's read of the first row and its write;
    // the plan is claimed by then (the claim is not a batch)
    let claimedFirst: string | null = null;
    const db = racingDb(async (raw) => {
      claimedFirst = await appliedAtOf(plan.planId);
      await raw
        .prepare("UPDATE link SET updated_at = '2099-01-01T00:00:00.000Z' WHERE id = ?")
        .bind(first.linkId)
        .run();
    });

    const res = await apply(token, plan.planId, { digest: plan.digest }, { DB: db });

    expect(res.status).toBe(200);
    expect(claimedFirst).not.toBeNull();
    expect(res.body.applied).toEqual([{ linkId: second.linkId, shortUrl: second.shortUrl }]);
    expect(res.body.refused).toEqual([
      { linkId: first.linkId, shortUrl: first.shortUrl, code: 'changed', message: CHANGED },
    ]);
    expect(await get(token, first.linkId)).toMatchObject({
      tags: ['a'],
      updatedAt: '2099-01-01T00:00:00.000Z',
    });
    expect(await updatesOf(first.linkId)).toHaveLength(0);
  });

  it('refuses every move when the target domain was deleted', async () => {
    const { token, host } = await setup();
    const target = await createDomainViaApi(token);
    const one = await linkOn(token, host);
    const two = await linkOn(token, host);
    const plan = await dryRun(token, {
      filter: { domain: host },
      operation: { kind: 'moveDomain', domain: target },
    });
    expect(plan.changes).toHaveLength(2);
    expect((await callApi(token, 'DELETE', `/domains/${target}`)).status).toBe(204);

    const res = await apply(token, plan.planId, { digest: plan.digest });

    expect(res.status).toBe(200);
    expect(res.body.applied).toEqual([]);
    expect(res.body.refused).toEqual(
      plan.changes.map((c: { linkId: string; shortUrl: string }) => ({
        linkId: c.linkId,
        shortUrl: c.shortUrl,
        code: 'unknown_domain',
        message: 'No such domain in this account.',
      })),
    );
    for (const link of [one, two]) {
      expect((await get(token, link.id)).domain).toBe(host);
      expect(await updatesOf(link.id)).toHaveLength(0);
    }
  });

  it('confirms a plan that matched nothing', async () => {
    const { token } = await setup();
    const plan = await dryRun(token, { filter: { tag: 'none' }, operation: ADD_B.operation });
    expect(plan.matched).toBe(0);

    const res = await apply(token, plan.planId, { digest: plan.digest });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ planId: plan.planId, applied: [], refused: [] });
    expect(await appliedAtOf(plan.planId)).not.toBeNull();
  });

  it('a failed write answers 500 and keeps the rows before it', async () => {
    const { token, plan } = await twoChanges();
    const [first, second] = plan.changes;
    const logs = captureLogs();

    const res = await apply(
      token,
      plan.planId,
      { digest: plan.digest },
      { DB: failingSecondBatch() },
    );

    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe('internal_error');
    expect(logs.text()).not.toContain('d1 down');
    expect((await get(token, first.linkId)).tags).toEqual(['a', 'b']);
    expect((await updatesOf(first.linkId)).map((u) => u.batch_id)).toEqual([plan.planId]);
    expect((await get(token, second.linkId)).tags).toEqual(['a']);
    expect(await updatesOf(second.linkId)).toHaveLength(0);
    expect(await appliedAtOf(plan.planId)).not.toBeNull();
  });

  describe('refusals', () => {
    it('double confirm: the second is refused and writes nothing', async () => {
      const { token, one, two, plan } = await twoChanges();
      expect((await apply(token, plan.planId, { digest: plan.digest })).status).toBe(200);

      const again = await apply(token, plan.planId, { digest: plan.digest });

      expect(again.status).toBe(409);
      expect(again.body.error).toEqual({
        code: 'plan_applied',
        message: 'This plan was already confirmed.',
      });
      for (const link of [one, two]) {
        expect(await updatesOf(link.id)).toHaveLength(1);
      }
    });

    it('two concurrent confirms: only one applies', async () => {
      const { token, one, two, plan } = await twoChanges();

      const results = await Promise.all([
        apply(token, plan.planId, { digest: plan.digest }),
        apply(token, plan.planId, { digest: plan.digest }),
      ]);

      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(results.find((r) => r.status === 409)!.body.error.code).toBe('plan_applied');
      for (const link of [one, two]) {
        expect(await updatesOf(link.id)).toHaveLength(1);
      }
    });

    it('expired plan: refused and nothing written', async () => {
      const { token, one, two, plan } = await twoChanges();
      await env.DB.prepare(
        "UPDATE bulk_plan SET expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?",
      )
        .bind(plan.planId)
        .run();

      const res = await apply(token, plan.planId, { digest: plan.digest });

      expect(res.status).toBe(409);
      expect(res.body.error).toEqual({
        code: 'plan_expired',
        message: 'This plan expired. Run the dry run again.',
      });
      expect(await appliedAtOf(plan.planId)).toBeNull();
      for (const link of [one, two]) {
        expect((await get(token, link.id)).tags).toEqual(['a']);
        expect(await updatesOf(link.id)).toHaveLength(0);
      }
    });

    it('digest mismatch: refused and nothing written', async () => {
      const { token, one, plan } = await twoChanges();
      const other = plan.digest.startsWith('0') ? '1'.repeat(64) : '0'.repeat(64);

      const res = await apply(token, plan.planId, { digest: other });

      expect(res.status).toBe(400);
      expect(res.body.error).toEqual({
        code: 'digest_mismatch',
        message: 'The digest does not match this plan. Use the digest the dry run returned.',
      });
      expect(await appliedAtOf(plan.planId)).toBeNull();
      expect(await updatesOf(one.id)).toHaveLength(0);
    });

    it("another plan's digest: refused", async () => {
      const { token, plan } = await twoChanges();
      const second = await dryRun(token, {
        filter: { tag: 'a' },
        operation: { kind: 'addTag', tag: 'c' },
      });

      const res = await apply(token, plan.planId, { digest: second.digest });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('digest_mismatch');
      expect(await appliedAtOf(plan.planId)).toBeNull();
      expect(await appliedAtOf(second.planId)).toBeNull();
    });

    it("another account's plan, or no plan: not found", async () => {
      const { token } = await setup();
      const theirs = await twoChanges();

      const res = await apply(token, theirs.plan.planId, { digest: theirs.plan.digest });

      expect(res.status).toBe(404);
      expect(res.body.error).toEqual({ code: 'not_found', message: 'No such bulk plan.' });
      expect(await appliedAtOf(theirs.plan.planId)).toBeNull();
      expect((await get(theirs.token, theirs.one.id)).tags).toEqual(['a']);

      const none = await apply(token, crypto.randomUUID(), { digest: '0'.repeat(64) });
      expect(none.status).toBe(404);
      expect(none.body.error.code).toBe('not_found');
    });

    it.each([
      ['a malformed digest', crypto.randomUUID(), { digest: 'ABC' }],
      ['an uppercase digest', crypto.randomUUID(), { digest: 'A'.repeat(64) }],
      ['no digest', crypto.randomUUID(), {}],
      ['an unknown key', crypto.randomUUID(), { digest: '0'.repeat(64), extra: 1 }],
      ['a planId that is not a uuid', 'not-a-uuid', { digest: '0'.repeat(64) }],
    ])('refuses %s as invalid_request', async (_label, planId, body) => {
      const { token } = await setup();
      const res = await apply(token, planId, body);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('invalid_request');
    });
  });
});

describe('bulk tools', () => {
  it('bulk_dry_run then bulk_confirm', async () => {
    const { token, one, two } = await twoChanges();
    // twoChanges stored a REST plan too; the tool makes its own

    const dry = await callTool(token, 'bulk_dry_run', ADD_B);

    expect(dry.isError).toBe(false);
    const { planId, digest, expiresAt } = dry.structured;
    expect(dry.structured.changes).toHaveLength(2);
    expect(dry.text[0]).toBe(
      `Dry run: 2 changes, 1 unchanged, 0 errors among 3 matched links. Nothing was written. To apply, call bulk_confirm with planId ${planId} and digest ${digest} before ${expiresAt}.`,
    );
    expect(JSON.parse(dry.text[1]!)).toEqual(dry.structured);
    expect((await get(token, one.id)).tags).toEqual(['a']);

    const confirm = await callTool(token, 'bulk_confirm', { planId, digest });

    expect(confirm.isError).toBe(false);
    expect(confirm.text[0]).toBe('Applied 2 of 2 changes; 0 refused.');
    expect(confirm.structured.planId).toBe(planId);
    expect(
      confirm.structured.applied.map((a: { linkId: string }) => a.linkId).sort(),
    ).toEqual([one.id, two.id].sort());
    expect((await updatesOf(one.id)).map((u) => u.batch_id)).toEqual([planId]);

    const again = await callTool(token, 'bulk_confirm', { planId, digest });
    expect(again.isError).toBe(true);
    expect(again.text[0]).toMatch(/^plan_applied:/);
  });

  it('bulk_confirm reports refused rows', async () => {
    const { token, one, two } = await twoChanges();
    const dry = await callTool(token, 'bulk_dry_run', ADD_B);
    expect((await callApi(token, 'DELETE', `/links/${one.id}`)).status).toBe(204);

    const confirm = await callTool(token, 'bulk_confirm', {
      planId: dry.structured.planId,
      digest: dry.structured.digest,
    });

    expect(confirm.text[0]).toBe('Applied 1 of 2 changes; 1 refused.');
    expect(confirm.structured.applied).toEqual([{ linkId: two.id, shortUrl: two.shortUrl }]);
    expect(confirm.structured.refused).toEqual([
      { linkId: one.id, shortUrl: one.shortUrl, code: 'gone', message: GONE },
    ]);
  });

  it('bulk_dry_run counts in the singular', async () => {
    const { token, host } = await setup();
    await linkOn(token, host, { tags: ['a'] });
    const dry = await callTool(token, 'bulk_dry_run', ADD_B);
    expect(dry.text[0]).toMatch(
      /^Dry run: 1 change, 0 unchanged, 0 errors among 1 matched link\. Nothing was written\./,
    );
    const confirm = await callTool(token, 'bulk_confirm', {
      planId: dry.structured.planId,
      digest: dry.structured.digest,
    });
    expect(confirm.text[0]).toBe('Applied 1 of 1 change; 0 refused.');
  });

  it('bulk_dry_run refuses an empty filter', async () => {
    const { token } = await setup();
    const dry = await callTool(token, 'bulk_dry_run', { filter: {}, operation: ADD_B.operation });
    expect(dry.isError).toBe(true);
    expect(dry.text[0]).toMatch(/^filter_required:/);
  });

  it('bulk_confirm refuses a malformed digest', async () => {
    const { token } = await setup();
    const res = await callTool(token, 'bulk_confirm', {
      planId: crypto.randomUUID(),
      digest: 'xyz',
    });
    expect(res.isError).toBe(true);
  });
});
