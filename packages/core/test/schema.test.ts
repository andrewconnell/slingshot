import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

const NOW = '2026-12-12T00:00:00.000Z';

const TABLES = [
  'account',
  'identity',
  'domain',
  'link',
  'tag',
  'link_tag',
  'template',
  'click_daily',
  'click_breakdown',
  'not_found_daily',
  'api_token',
  'change_log',
];

const uuid = () => crypto.randomUUID();

// Each test seeds its own rows under fresh ids, so tests do not depend
// on whether storage is shared between them.
async function seedAccount(): Promise<string> {
  const id = uuid();
  await env.DB.prepare(
    'INSERT INTO account (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)',
  )
    .bind(id, 'test', NOW, NOW)
    .run();
  return id;
}

function insertDomain(
  accountId: string,
  hostname: string,
  fallback: { kind: string; url: string | null } = {
    kind: 'not-found',
    url: null,
  },
) {
  return env.DB.prepare(
    `INSERT INTO domain (id, account_id, hostname, fallback_kind,
       fallback_url, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).bind(uuid(), accountId, hostname, fallback.kind, fallback.url, NOW, NOW);
}

async function seedDomain(): Promise<string> {
  const accountId = await seedAccount();
  const id = uuid();
  await env.DB.prepare(
    `INSERT INTO domain (id, account_id, hostname, fallback_kind,
       created_at, updated_at)
     VALUES (?, ?, ?, 'not-found', ?, ?)`,
  )
    .bind(id, accountId, `${id}.test`, NOW, NOW)
    .run();
  return id;
}

function insertLink(
  domainId: string,
  slug: string,
  extra: { id?: string; status?: number; shortioId?: string | null } = {},
) {
  return env.DB.prepare(
    `INSERT INTO link (id, domain_id, slug, destination, status,
       shortio_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(
    extra.id ?? uuid(),
    domainId,
    slug,
    'https://example.com/',
    extra.status ?? 302,
    extra.shortioId ?? null,
    NOW,
    NOW,
  );
}

async function seedLink(domainId?: string): Promise<string> {
  const id = uuid();
  await insertLink(domainId ?? (await seedDomain()), uuid(), { id }).run();
  return id;
}

function insertClickDaily(linkId: string, date: string, source: string) {
  return env.DB.prepare(
    `INSERT INTO click_daily (link_id, date, source, clicks)
     VALUES (?, ?, ?, 1)`,
  ).bind(linkId, date, source);
}

function insertBreakdown(linkId: string, period: string, source: string) {
  return env.DB.prepare(
    `INSERT INTO click_breakdown (link_id, period, dimension, value,
       source, clicks)
     VALUES (?, ?, 'country', 'US', ?, 1)`,
  ).bind(linkId, period, source);
}

async function count(sql: string, ...params: unknown[]): Promise<number> {
  const row = await env.DB.prepare(sql)
    .bind(...params)
    .first<{ n: number }>();
  return row?.n ?? -1;
}

describe('D1 schema', () => {
  it('creates every table', async () => {
    const { results } = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table'",
    ).all<{ name: string }>();
    const names = results.map((r) => r.name);
    for (const table of TABLES) expect(names).toContain(table);
  });

  describe('link', () => {
    it('treats slugs that differ only by case as different', async () => {
      const domainId = await seedDomain();
      await insertLink(domainId, '7YpFM7').run();
      await insertLink(domainId, '7ypfm7').run();
      expect(
        await count(
          'SELECT count(*) AS n FROM link WHERE domain_id = ?',
          domainId,
        ),
      ).toBe(2);
    });

    it('rejects the same slug twice on one domain', async () => {
      const domainId = await seedDomain();
      await insertLink(domainId, '7YpFM7').run();
      await expect(insertLink(domainId, '7YpFM7').run()).rejects.toThrow(
        /UNIQUE constraint failed/,
      );
    });

    it('allows the same slug on another domain', async () => {
      await insertLink(await seedDomain(), '7YpFM7').run();
      await insertLink(await seedDomain(), '7YpFM7').run();
    });

    it('defaults status to 302 and passthrough to off', async () => {
      const domainId = await seedDomain();
      const id = uuid();
      await env.DB.prepare(
        `INSERT INTO link (id, domain_id, slug, destination, created_at,
           updated_at)
         VALUES (?, ?, 'a', 'https://example.com/', ?, ?)`,
      )
        .bind(id, domainId, NOW, NOW)
        .run();
      const row = await env.DB.prepare(
        'SELECT status, og_passthrough, source FROM link WHERE id = ?',
      )
        .bind(id)
        .first();
      expect(row).toEqual({
        status: 302,
        og_passthrough: 0,
        source: 'created',
      });
    });

    it.each([301, 302, 307, 308])('accepts status %i', async (status) => {
      await insertLink(await seedDomain(), 'a', { status }).run();
    });

    it.each([200, 303, 404])('rejects status %i', async (status) => {
      await expect(
        insertLink(await seedDomain(), 'a', { status }).run(),
      ).rejects.toThrow(/CHECK constraint failed/);
    });

    it('rejects a non-boolean og_passthrough', async () => {
      const id = await seedLink();
      await expect(
        env.DB.prepare('UPDATE link SET og_passthrough = 2 WHERE id = ?')
          .bind(id)
          .run(),
      ).rejects.toThrow(/CHECK constraint failed/);
    });

    it('rejects an unknown source', async () => {
      const id = await seedLink();
      await expect(
        env.DB.prepare("UPDATE link SET source = 'other' WHERE id = ?")
          .bind(id)
          .run(),
      ).rejects.toThrow(/CHECK constraint failed/);
    });

    it('allows many links without a short.io id', async () => {
      const domainId = await seedDomain();
      await insertLink(domainId, 'a', { shortioId: null }).run();
      await insertLink(domainId, 'b', { shortioId: null }).run();
    });

    it('rejects a duplicate short.io id', async () => {
      const shortioId = uuid();
      await insertLink(await seedDomain(), 'a', { shortioId }).run();
      await expect(
        insertLink(await seedDomain(), 'b', { shortioId }).run(),
      ).rejects.toThrow(/UNIQUE constraint failed/);
    });

    it('rejects a link on an unknown domain', async () => {
      await expect(insertLink(uuid(), 'a').run()).rejects.toThrow(
        /FOREIGN KEY constraint failed/,
      );
    });
  });

  describe('domain', () => {
    it('rejects the same hostname twice', async () => {
      const accountId = await seedAccount();
      await insertDomain(accountId, 'aconn.me').run();
      await expect(insertDomain(accountId, 'aconn.me').run()).rejects.toThrow(
        /UNIQUE constraint failed/,
      );
    });

    it('rejects a hostname that is not lowercase', async () => {
      await expect(
        insertDomain(await seedAccount(), 'ACONN.me').run(),
      ).rejects.toThrow(/CHECK constraint failed/);
    });

    it('accepts a redirect fallback with a URL', async () => {
      await insertDomain(await seedAccount(), `${uuid()}.test`, {
        kind: 'redirect',
        url: 'https://example.com/',
      }).run();
    });

    it.each([
      ['redirect without a URL', 'redirect', null],
      ['not-found with a URL', 'not-found', 'https://example.com/'],
      ['an unknown kind', 'gone', null],
    ])('rejects a fallback of %s', async (_name, kind, url) => {
      await expect(
        insertDomain(await seedAccount(), `${uuid()}.test`, {
          kind,
          url,
        }).run(),
      ).rejects.toThrow(/CHECK constraint failed/);
    });

    describe('with a default template', () => {
      async function seedDefaultTemplate() {
        const domainId = await seedDomain();
        const templateId = uuid();
        await env.DB.batch([
          env.DB.prepare(
            `INSERT INTO template (id, account_id, domain_id, name,
               created_at, updated_at)
             SELECT ?, account_id, id, 'social-linkedin', ?, ?
             FROM domain WHERE id = ?`,
          ).bind(templateId, NOW, NOW, domainId),
          env.DB.prepare(
            'UPDATE domain SET default_template_id = ? WHERE id = ?',
          ).bind(templateId, domainId),
        ]);
        return { domainId, templateId };
      }

      it('blocks deleting that template', async () => {
        const { templateId } = await seedDefaultTemplate();
        await expect(
          env.DB.prepare('DELETE FROM template WHERE id = ?')
            .bind(templateId)
            .run(),
        ).rejects.toThrow(/FOREIGN KEY constraint failed/);
      });

      it('can be deleted without links, taking its templates', async () => {
        const { domainId, templateId } = await seedDefaultTemplate();
        await env.DB.prepare('DELETE FROM domain WHERE id = ?')
          .bind(domainId)
          .run();
        expect(
          await count(
            'SELECT count(*) AS n FROM template WHERE id = ?',
            templateId,
          ),
        ).toBe(0);
      });
    });

    it('cannot be deleted while it has links', async () => {
      const domainId = await seedDomain();
      await seedLink(domainId);
      await expect(
        env.DB.prepare('DELETE FROM domain WHERE id = ?').bind(domainId).run(),
      ).rejects.toThrow(/FOREIGN KEY constraint failed/);
    });
  });

  describe('link children', () => {
    it('are deleted with their link', async () => {
      const domainId = await seedDomain();
      const linkId = await seedLink(domainId);
      const accountId = (await env.DB.prepare(
        'SELECT account_id FROM domain WHERE id = ?',
      )
        .bind(domainId)
        .first<{ account_id: string }>())!.account_id;
      const tagId = uuid();
      await env.DB.batch([
        env.DB.prepare(
          'INSERT INTO tag (id, account_id, name, created_at) VALUES (?, ?, ?, ?)',
        ).bind(tagId, accountId, 'social', NOW),
        env.DB.prepare(
          'INSERT INTO link_tag (link_id, tag_id) VALUES (?, ?)',
        ).bind(linkId, tagId),
        insertClickDaily(linkId, '2026-12-01', 'edge'),
        insertBreakdown(linkId, 'all', 'shortio'),
      ]);

      await env.DB.prepare('DELETE FROM link WHERE id = ?').bind(linkId).run();

      for (const table of ['link_tag', 'click_daily', 'click_breakdown']) {
        expect(
          await count(
            `SELECT count(*) AS n FROM ${table} WHERE link_id = ?`,
            linkId,
          ),
        ).toBe(0);
      }
      // the tag itself outlives the link
      expect(
        await count('SELECT count(*) AS n FROM tag WHERE id = ?', tagId),
      ).toBe(1);
    });
  });

  describe('click_daily', () => {
    it('rejects a second row for the same link, date and source', async () => {
      const linkId = await seedLink();
      await insertClickDaily(linkId, '2026-12-01', 'edge').run();
      await expect(
        insertClickDaily(linkId, '2026-12-01', 'edge').run(),
      ).rejects.toThrow(/UNIQUE constraint failed/);
    });

    it('accepts the same day from shortio and edge', async () => {
      const linkId = await seedLink();
      await insertClickDaily(linkId, '2026-12-01', 'shortio').run();
      await insertClickDaily(linkId, '2026-12-01', 'edge').run();
      expect(
        await count(
          'SELECT count(*) AS n FROM click_daily WHERE link_id = ?',
          linkId,
        ),
      ).toBe(2);
    });

    it('rejects an unknown source', async () => {
      await expect(
        insertClickDaily(await seedLink(), '2026-12-01', 'other').run(),
      ).rejects.toThrow(/CHECK constraint failed/);
    });

    it('rejects a date that is not YYYY-MM-DD', async () => {
      await expect(
        insertClickDaily(await seedLink(), '2026-12-1', 'edge').run(),
      ).rejects.toThrow(/CHECK constraint failed/);
    });
  });

  describe('click_breakdown', () => {
    it('accepts a date or the whole-period marker', async () => {
      const linkId = await seedLink();
      await insertBreakdown(linkId, '2026-12-01', 'edge').run();
      await insertBreakdown(linkId, 'all', 'shortio').run();
    });

    it('rejects any other period', async () => {
      await expect(
        insertBreakdown(await seedLink(), 'forever', 'edge').run(),
      ).rejects.toThrow(/CHECK constraint failed/);
    });

    it('rejects an unknown source', async () => {
      await expect(
        insertBreakdown(await seedLink(), 'all', 'other').run(),
      ).rejects.toThrow(/CHECK constraint failed/);
    });

    it('rejects a duplicate key', async () => {
      const linkId = await seedLink();
      await insertBreakdown(linkId, 'all', 'shortio').run();
      await expect(
        insertBreakdown(linkId, 'all', 'shortio').run(),
      ).rejects.toThrow(/UNIQUE constraint failed/);
    });
  });

  describe('not_found_daily', () => {
    it('rejects a second row for the same domain, path and date', async () => {
      const domainId = await seedDomain();
      const insert = () =>
        env.DB.prepare(
          `INSERT INTO not_found_daily (domain_id, path, date, hits)
           VALUES (?, '/wp-admin', '2026-12-01', 1)`,
        )
          .bind(domainId)
          .run();
      await insert();
      await expect(insert()).rejects.toThrow(/UNIQUE constraint failed/);
    });
  });

  describe('identity', () => {
    it('rejects the same provider and subject twice', async () => {
      const accountId = await seedAccount();
      const subject = uuid();
      const insert = () =>
        env.DB.prepare(
          `INSERT INTO identity (id, account_id, provider, subject,
             created_at)
           VALUES (?, ?, 'github', ?, ?)`,
        )
          .bind(uuid(), accountId, subject, NOW)
          .run();
      await insert();
      await expect(insert()).rejects.toThrow(/UNIQUE constraint failed/);
    });
  });

  describe('api_token', () => {
    it('rejects a duplicate token hash', async () => {
      const accountId = await seedAccount();
      const hash = uuid();
      const insert = () =>
        env.DB.prepare(
          `INSERT INTO api_token (id, account_id, name, token_hash,
             created_at)
           VALUES (?, ?, 'cli', ?, ?)`,
        )
          .bind(uuid(), accountId, hash, NOW)
          .run();
      await insert();
      await expect(insert()).rejects.toThrow(/UNIQUE constraint failed/);
    });
  });

  describe('change_log', () => {
    it('keeps entries after their link is deleted', async () => {
      const linkId = await seedLink();
      await env.DB.prepare(
        `INSERT INTO change_log (id, link_id, actor_kind, actor_id, action,
           before_json, after_json, created_at)
         VALUES (?, ?, 'api_token', ?, 'delete', '{}', NULL, ?)`,
      )
        .bind(uuid(), linkId, uuid(), NOW)
        .run();
      await env.DB.prepare('DELETE FROM link WHERE id = ?').bind(linkId).run();
      expect(
        await count(
          'SELECT count(*) AS n FROM change_log WHERE link_id = ?',
          linkId,
        ),
      ).toBe(1);
    });
  });

  describe('migrations', () => {
    it('re-applying them is a no-op', async () => {
      await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
      await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
    });

    it('re-running the raw SQL is a no-op', async () => {
      const [initial] = env.TEST_MIGRATIONS;
      expect(initial?.name).toBe('0001_initial.sql');
      const before = await env.DB.prepare(
        'SELECT type, name, sql FROM sqlite_master ORDER BY name',
      ).all();
      await env.DB.batch(
        initial!.queries.map((query) => env.DB.prepare(query)),
      );
      const after = await env.DB.prepare(
        'SELECT type, name, sql FROM sqlite_master ORDER BY name',
      ).all();
      expect(after.results).toEqual(before.results);
    });
  });
});
