import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { planDigest } from '../src/bulk/service';
import {
  callApi,
  createDomainViaApi,
  createLinkViaApi,
  newAccount,
  seedLinks,
} from './helpers/api';
import { captureLogs } from './helpers/fetch-mock';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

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

function dryRun(token: string, body: unknown) {
  return callApi(token, 'POST', '/bulk/dry-run', body);
}

interface PlanRow {
  id: string;
  operation_json: string;
  filter_json: string;
  items_json: string;
  digest: string;
  created_at: string;
  expires_at: string;
  applied_at: string | null;
}

async function plansOf(accountId: string): Promise<PlanRow[]> {
  const { results } = await env.DB.prepare('SELECT * FROM bulk_plan WHERE account_id = ?')
    .bind(accountId)
    .all<PlanRow>();
  return results;
}

async function updatedAtOf(id: string): Promise<string> {
  const row = await env.DB.prepare('SELECT updated_at FROM link WHERE id = ?')
    .bind(id)
    .first<{ updated_at: string }>();
  return row!.updated_at;
}

// Links in the order the dry run reads them: newest first, then by id.
// reason: tests read arbitrary JSON
function newestFirst(a: any, b: any): number {
  if (a.createdAt !== b.createdAt) {
    return a.createdAt < b.createdAt ? 1 : -1;
  }
  return a.id < b.id ? 1 : -1;
}

// Error rows by link id, for comparing lists whose read order depends
// on ids.
function byId(a: { linkId: string }, b: { linkId: string }): number {
  return a.linkId < b.linkId ? -1 : 1;
}

describe('POST /bulk/dry-run', () => {
  it('plans addTag over the filter and writes nothing to the links', async () => {
    const { token, accountId, host } = await setup();
    const sibling = await createDomainViaApi(token);
    const one = await linkOn(token, host, { tags: ['a'] });
    const two = await linkOn(token, sibling, { tags: ['a'] });
    const both = await linkOn(token, host, { tags: ['a', 'b'] });
    await linkOn(token, host, { tags: ['c'] });
    const stranger = await setup();
    await linkOn(stranger.token, stranger.host, { tags: ['a'] });
    const operation = { kind: 'addTag', tag: 'b' };

    const res = await dryRun(token, { filter: { tag: 'a' }, operation });

    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.body.planId).toMatch(UUID);
    expect(res.body.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(Math.abs(Date.parse(res.body.expiresAt) - (Date.now() + 15 * 60 * 1000))).toBeLessThan(
      5000,
    );
    expect(res.body.operation).toEqual(operation);
    expect(res.body.filter).toEqual({ tag: 'a' });
    expect(res.body.matched).toBe(3);
    expect(res.body.unchanged).toBe(1);
    expect(res.body.errors).toEqual([]);
    const changed = [one, two].sort(newestFirst);
    expect(res.body.changes).toEqual(
      changed.map((link) => ({
        linkId: link.id,
        shortUrl: link.shortUrl,
        field: 'tags',
        before: ['a'],
        after: ['a', 'b'],
      })),
    );

    for (const link of [one, two, both]) {
      expect(await updatedAtOf(link.id)).toBe(link.updatedAt);
    }
    const logged = await env.DB.prepare(
      `SELECT count(*) AS n FROM change_log WHERE link_id IN (?, ?, ?) AND action <> 'create'`,
    )
      .bind(one.id, two.id, both.id)
      .first<{ n: number }>();
    expect(logged!.n).toBe(0);

    const plans = await plansOf(accountId);
    expect(plans).toHaveLength(1);
    const plan = plans[0]!;
    expect(plan.id).toBe(res.body.planId);
    expect(plan.digest).toBe(res.body.digest);
    expect(plan.expires_at).toBe(res.body.expiresAt);
    expect(plan.applied_at).toBeNull();
    expect(JSON.parse(plan.operation_json)).toEqual(operation);
    expect(JSON.parse(plan.filter_json)).toEqual({ tag: 'a' });
    const items = JSON.parse(plan.items_json);
    expect(items).toEqual(
      changed.map((link) => ({
        id: link.id,
        updatedAt: link.updatedAt,
        shortUrl: link.shortUrl,
        input: { tags: ['a', 'b'] },
      })),
    );
    expect(plan.digest).toBe(await planDigest(accountId, operation as never, items));
    expect(await plansOf(stranger.accountId)).toEqual([]);
  });

  it('refuses a 21st tag, and compares tags case-sensitively', async () => {
    const { token, host } = await setup();
    const twenty = Array.from({ length: 20 }, (_, i) => `t${i}`);
    const full = await linkOn(token, host, { tags: twenty });
    const lower = await linkOn(token, host, { tags: ['t0', 'b'] });

    const res = await dryRun(token, {
      filter: { tag: 't0' },
      operation: { kind: 'addTag', tag: 'B' },
    });
    expect(res.status).toBe(200);
    expect(res.body.matched).toBe(2);
    expect(res.body.unchanged).toBe(0);
    expect(res.body.errors).toEqual([
      {
        linkId: full.id,
        shortUrl: full.shortUrl,
        code: 'too_many_tags',
        message: `${full.shortUrl} already has 20 tags.`,
      },
    ]);
    expect(res.body.changes).toEqual([
      {
        linkId: lower.id,
        shortUrl: lower.shortUrl,
        field: 'tags',
        before: ['b', 't0'],
        after: ['B', 'b', 't0'],
      },
    ]);

    // a tag the full link already has is no change, not an error
    const present = await dryRun(token, {
      filter: { tag: 't0' },
      operation: { kind: 'addTag', tag: 't0' },
    });
    expect(present.body.unchanged).toBe(2);
    expect(present.body.changes).toEqual([]);
    expect(present.body.errors).toEqual([]);
  });

  it('plans removeTag for the links that have the tag', async () => {
    const { token, accountId, host } = await setup();
    const tagged = await linkOn(token, host, { tags: ['a', 'b'] });
    await linkOn(token, host, { tags: ['b'] });

    const res = await dryRun(token, {
      filter: { domain: host },
      operation: { kind: 'removeTag', tag: 'a' },
    });
    expect(res.status).toBe(200);
    expect(res.body.matched).toBe(2);
    expect(res.body.unchanged).toBe(1);
    expect(res.body.changes).toEqual([
      {
        linkId: tagged.id,
        shortUrl: tagged.shortUrl,
        field: 'tags',
        before: ['a', 'b'],
        after: ['b'],
      },
    ]);
    const [plan] = await plansOf(accountId);
    expect(JSON.parse(plan!.items_json)).toEqual([
      {
        id: tagged.id,
        updatedAt: tagged.updatedAt,
        shortUrl: tagged.shortUrl,
        input: { tags: ['b'] },
      },
    ]);
  });

  describe('moveDomain', () => {
    it('slug collisions are errors, not changes', async () => {
      const { token, accountId } = await setup();
      const d1 = await createDomainViaApi(token);
      const d2 = await createDomainViaApi(token);
      const d3 = await createDomainViaApi(token);
      const x1 = await linkOn(token, d1, { slug: 'x', tags: ['m'] });
      const x2 = await linkOn(token, d2, { slug: 'x', tags: ['m'] });
      const y = await linkOn(token, d1, { slug: 'y', tags: ['m'] });
      await linkOn(token, d3, { slug: 'y' });
      const [first, second] = [x1, x2].sort(newestFirst);

      const res = await dryRun(token, {
        filter: { tag: 'm' },
        operation: { kind: 'moveDomain', domain: d3.toUpperCase() },
      });
      expect(res.status).toBe(200);
      expect(res.body.operation).toEqual({ kind: 'moveDomain', domain: d3.toUpperCase() });
      expect(res.body.matched).toBe(3);
      expect(res.body.unchanged).toBe(0);
      expect(res.body.changes).toEqual([
        {
          linkId: first.id,
          shortUrl: first.shortUrl,
          field: 'domain',
          before: first.domain,
          after: d3,
        },
      ]);
      expect([...res.body.errors].sort(byId)).toEqual(
        [
          {
            linkId: second.id,
            shortUrl: second.shortUrl,
            code: 'slug_taken',
            message: `x is already a link on ${d3}.`,
          },
          {
            linkId: y.id,
            shortUrl: y.shortUrl,
            code: 'slug_taken',
            message: `y is already a link on ${d3}.`,
          },
        ].sort(byId),
      );
      const [plan] = await plansOf(accountId);
      expect(JSON.parse(plan!.items_json)).toEqual([
        {
          id: first.id,
          updatedAt: first.updatedAt,
          shortUrl: first.shortUrl,
          input: { domain: d3 },
        },
      ]);
    });

    it('leaves a link on its own domain unchanged', async () => {
      const { token, host } = await setup();
      await linkOn(token, host);
      const res = await dryRun(token, {
        filter: { domain: host },
        operation: { kind: 'moveDomain', domain: host },
      });
      expect(res.status).toBe(200);
      expect(res.body.matched).toBe(1);
      expect(res.body.unchanged).toBe(1);
      expect(res.body.changes).toEqual([]);
      expect(res.body.errors).toEqual([]);
    });

    it('refuses an unknown target domain before storing a plan', async () => {
      const { token, accountId, host } = await setup();
      await linkOn(token, host);
      const stranger = await setup();
      for (const domain of ['nope.example.net', stranger.host]) {
        const res = await dryRun(token, {
          filter: { domain: host },
          operation: { kind: 'moveDomain', domain },
        });
        expect(res.status).toBe(400);
        expect(res.body.error).toEqual({
          code: 'unknown_domain',
          message: 'No such domain in this account.',
        });
      }
      expect(await plansOf(accountId)).toEqual([]);
    });

    it('refuses a move that would make the link point at itself', async () => {
      const { token, host } = await setup();
      const target = await createDomainViaApi(token);
      const loops = await linkOn(token, host, { slug: 'z', destination: `https://${target}/z` });
      const expiredLoops = await linkOn(token, host, {
        slug: 'e',
        expiresAt: '2030-01-01T00:00:00Z',
        expiredDestination: `https://${target}/e`,
      });
      const fine = await linkOn(token, host, {
        slug: 'f',
        expiresAt: '2030-01-01T00:00:00Z',
        expiredDestination: `https://${target}/other`,
      });

      const res = await dryRun(token, {
        filter: { domain: host },
        operation: { kind: 'moveDomain', domain: target },
      });
      expect(res.status).toBe(200);
      expect(res.body.matched).toBe(3);
      expect([...res.body.errors].sort(byId)).toEqual(
        [
          {
            linkId: loops.id,
            shortUrl: loops.shortUrl,
            code: 'destination_loops',
            message: 'The destination is this short link itself.',
          },
          {
            linkId: expiredLoops.id,
            shortUrl: expiredLoops.shortUrl,
            code: 'destination_loops',
            message: 'The expiredDestination is this short link itself.',
          },
        ].sort(byId),
      );
      expect(res.body.changes).toEqual([
        { linkId: fine.id, shortUrl: fine.shortUrl, field: 'domain', before: host, after: target },
      ]);
    });

    it('answers 500 for a stored destination that is not a URL', async () => {
      const { token, host } = await setup();
      const target = await createDomainViaApi(token);
      const link = await linkOn(token, host);
      await env.DB.prepare("UPDATE link SET destination = 'not a url' WHERE id = ?")
        .bind(link.id)
        .run();
      const logs = captureLogs();
      const res = await dryRun(token, {
        filter: { domain: host },
        operation: { kind: 'moveDomain', domain: target },
      });
      expect(res.status).toBe(500);
      expect(res.body.error.code).toBe('internal_error');
      expect(logs.text()).toBe('api error TypeError');
    });
  });

  describe('setExpiry', () => {
    it('plans a new expiry, normalized', async () => {
      const { token, accountId, host } = await setup();
      const link = await linkOn(token, host);
      const res = await dryRun(token, {
        filter: { domain: host },
        operation: { kind: 'setExpiry', expiresAt: '2030-01-01T00:00:00Z' },
      });
      expect(res.status).toBe(200);
      expect(res.body.operation).toEqual({
        kind: 'setExpiry',
        expiresAt: '2030-01-01T00:00:00.000Z',
      });
      expect(res.body.changes).toEqual([
        {
          linkId: link.id,
          shortUrl: link.shortUrl,
          field: 'expiresAt',
          before: null,
          after: '2030-01-01T00:00:00.000Z',
        },
      ]);
      const [plan] = await plansOf(accountId);
      expect(JSON.parse(plan!.items_json)[0].input).toEqual({
        expiresAt: '2030-01-01T00:00:00.000Z',
      });

      // the same expiry again is no change
      await env.DB.prepare("UPDATE link SET expires_at = '2030-01-01T00:00:00.000Z' WHERE id = ?")
        .bind(link.id)
        .run();
      const same = await dryRun(token, {
        filter: { domain: host },
        operation: { kind: 'setExpiry', expiresAt: '2030-01-01T01:00:00+01:00' },
      });
      expect(same.body.unchanged).toBe(1);
      expect(same.body.changes).toEqual([]);
    });

    it('refuses an expiry before the start', async () => {
      const { token, host } = await setup();
      const link = await linkOn(token, host, { startsAt: '2031-01-01T00:00:00Z' });
      const res = await dryRun(token, {
        filter: { domain: host },
        operation: { kind: 'setExpiry', expiresAt: '2030-01-01T00:00:00Z' },
      });
      expect(res.status).toBe(200);
      expect(res.body.changes).toEqual([]);
      expect(res.body.errors).toEqual([
        {
          linkId: link.id,
          shortUrl: link.shortUrl,
          code: 'invalid_schedule',
          message: 'expiresAt must be after startsAt.',
        },
      ]);
    });

    it('refuses clearing the expiry of a link with an expired destination', async () => {
      const { token, host } = await setup();
      const link = await linkOn(token, host, {
        expiresAt: '2030-01-01T00:00:00Z',
        expiredDestination: 'https://www.example.com/gone',
      });
      await linkOn(token, host);
      const res = await dryRun(token, {
        filter: { domain: host },
        operation: { kind: 'setExpiry', expiresAt: null },
      });
      expect(res.status).toBe(200);
      expect(res.body.matched).toBe(2);
      expect(res.body.unchanged).toBe(1);
      expect(res.body.changes).toEqual([]);
      expect(res.body.errors).toEqual([
        {
          linkId: link.id,
          shortUrl: link.shortUrl,
          code: 'invalid_schedule',
          message: 'expiredDestination needs expiresAt.',
        },
      ]);
    });
  });

  describe('limits', () => {
    it('empty filter: refused before a plan is stored', async () => {
      const { token, accountId, host } = await setup();
      await linkOn(token, host, { tags: ['a'] });
      const res = await dryRun(token, { filter: {}, operation: { kind: 'addTag', tag: 'b' } });
      expect(res.status).toBe(400);
      expect(res.body.error).toEqual({
        code: 'filter_required',
        message: 'Name at least one filter. To change every link on a domain, filter by domain.',
      });
      expect(await plansOf(accountId)).toEqual([]);
    });

    it('too many links: refused before a plan is stored', async () => {
      const { token, accountId, host } = await setup();
      await seedLinks(accountId, host, 101, { tags: ['many'] });
      const res = await dryRun(token, {
        filter: { tag: 'many' },
        operation: { kind: 'addTag', tag: 'b' },
      });
      expect(res.status).toBe(400);
      expect(res.body.error).toEqual({
        code: 'too_many_links',
        message: 'More than 100 links match. Narrow the filter.',
      });
      expect(await plansOf(accountId)).toEqual([]);
    });

    it('plans exactly 100 links', async () => {
      const { token, accountId, host } = await setup();
      const ids = await seedLinks(accountId, host, 100, { tags: ['many'] });
      const res = await dryRun(token, {
        filter: { tag: 'many' },
        operation: { kind: 'addTag', tag: 'b' },
      });
      expect(res.status).toBe(200);
      expect(res.body.matched).toBe(100);
      expect(res.body.changes).toHaveLength(100);
      const [plan] = await plansOf(accountId);
      expect(JSON.parse(plan!.items_json).map((item: { id: string }) => item.id).sort()).toEqual(
        [...ids].sort(),
      );
    });

    it('matches nothing when the filter domain is not a hostname', async () => {
      const { token, host } = await setup();
      await linkOn(token, host);
      const res = await dryRun(token, {
        filter: { domain: 'not a hostname' },
        operation: { kind: 'addTag', tag: 'b' },
      });
      expect(res.status).toBe(200);
      expect(res.body.matched).toBe(0);
      expect(res.body.unchanged).toBe(0);
      expect(res.body.changes).toEqual([]);
      expect(res.body.errors).toEqual([]);
    });
  });

  describe('validation', () => {
    const op = { kind: 'addTag', tag: 'b' };
    it.each([
      ['an unknown operation key', { filter: { tag: 'a' }, operation: { ...op, x: 1 } }],
      ['an unknown filter key', { filter: { tag: 'a', limit: 5 }, operation: op }],
      ['an unknown kind', { filter: { tag: 'a' }, operation: { ...op, kind: 'rename' } }],
      ['an unknown body key', { filter: { tag: 'a' }, operation: op, x: 1 }],
      [
        'a bad expiry',
        { filter: { tag: 'a' }, operation: { kind: 'setExpiry', expiresAt: 'soon' } },
      ],
      ['no operation', { filter: { tag: 'a' } }],
    ])('refuses %s', async (_label, body) => {
      const { token, accountId } = await setup();
      const res = await dryRun(token, body);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('invalid_request');
      expect(await plansOf(accountId)).toEqual([]);
    });
  });

  it('prunes the account expired plans and keeps the rest', async () => {
    const { token, accountId, host } = await setup();
    const stranger = await setup();
    await linkOn(token, host);
    const insert = (account: string, expiresAt: string) => {
      const id = crypto.randomUUID();
      return env.DB.prepare(
        `INSERT INTO bulk_plan (id, account_id, operation_json, filter_json, items_json,
           digest, created_at, expires_at)
         VALUES (?, ?, '{}', '{}', '[]', 'd', '2026-01-01T00:00:00.000Z', ?)`,
      )
        .bind(id, account, expiresAt)
        .run()
        .then(() => id);
    };
    const expired = await insert(accountId, '2026-01-01T00:15:00.000Z');
    const live = await insert(accountId, '9999-01-01T00:00:00.000Z');
    const foreign = await insert(stranger.accountId, '2026-01-01T00:15:00.000Z');

    const res = await dryRun(token, {
      filter: { domain: host },
      operation: { kind: 'addTag', tag: 'b' },
    });
    expect(res.status).toBe(200);
    const ids = (await plansOf(accountId)).map((p) => p.id).sort();
    expect(ids).toEqual([live, res.body.planId].sort());
    expect(ids).not.toContain(expired);
    expect((await plansOf(stranger.accountId)).map((p) => p.id)).toEqual([foreign]);
  });
});
