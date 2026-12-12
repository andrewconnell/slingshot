import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  domainRecordFromRow,
  findDomainRow,
  findLinkRow,
  linkRecordFromRow,
} from '../src/d1';
import type { DomainRow, LinkRow } from '../src/d1';

const NOW = '2026-01-01T00:00:00Z';

function minimalRow(overrides: Partial<LinkRow> = {}): LinkRow {
  return {
    id: 'link-min',
    destination: 'https://example.com/min',
    title: null,
    status: 302,
    utm_source: null,
    utm_medium: null,
    utm_campaign: null,
    utm_term: null,
    utm_content: null,
    starts_at: null,
    expires_at: null,
    expired_destination: null,
    og_title: null,
    og_description: null,
    og_image: null,
    og_site_name: null,
    og_title_override: null,
    og_description_override: null,
    og_image_override: null,
    og_site_name_override: null,
    og_passthrough: 0,
    created_at: NOW,
    ...overrides,
  };
}

function domainRow(overrides: Partial<DomainRow> = {}): DomainRow {
  return {
    id: 'dom-x',
    root_destination: null,
    fallback_kind: 'not-found',
    fallback_url: null,
    ...overrides,
  };
}

async function insertLink(
  id: string,
  domainId: string,
  slug: string,
  destination: string,
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO link (id, domain_id, slug, destination, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?5)`,
  )
    .bind(id, domainId, slug, destination, NOW)
    .run();
}

describe('D1 lookups', () => {
  beforeAll(async () => {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO account (id, name, created_at, updated_at)
         VALUES ('acct-1', 'Test', ?1, ?1)`,
      ).bind(NOW),
      env.DB.prepare(
        `INSERT INTO domain (id, account_id, hostname, root_destination,
           fallback_kind, fallback_url, created_at, updated_at)
         VALUES ('dom-aconn', 'acct-1', 'aconn.me',
           'https://example.com/root', 'not-found', NULL, ?1, ?1)`,
      ).bind(NOW),
      env.DB.prepare(
        `INSERT INTO domain (id, account_id, hostname, root_destination,
           fallback_kind, fallback_url, created_at, updated_at)
         VALUES ('dom-vtns', 'acct-1', 'vtns.io', NULL, 'redirect',
           'https://example.com/fallback', ?1, ?1)`,
      ).bind(NOW),
    ]);
    await insertLink(
      'link-upper',
      'dom-aconn',
      '7YpFM7',
      'https://example.com/upper',
    );
    await insertLink(
      'link-lower',
      'dom-aconn',
      '7ypfm7',
      'https://example.com/lower',
    );
    await insertLink(
      'link-vtns',
      'dom-vtns',
      'only-vtns',
      'https://example.com/vtns',
    );
  });

  describe('findLinkRow', () => {
    it('matches the slug case-sensitively', async () => {
      const upper = await findLinkRow(env.DB, 'aconn.me', '7YpFM7');
      const lower = await findLinkRow(env.DB, 'aconn.me', '7ypfm7');
      expect(upper?.destination).toBe('https://example.com/upper');
      expect(lower?.destination).toBe('https://example.com/lower');
    });

    it('normalizes the hostname', async () => {
      const row = await findLinkRow(env.DB, 'AConn.ME.', '7YpFM7');
      expect(row?.id).toBe('link-upper');
    });

    it('returns every LinkRow column', async () => {
      const row = await findLinkRow(env.DB, 'aconn.me', '7YpFM7');
      expect(row).toEqual(
        minimalRow({
          id: 'link-upper',
          destination: 'https://example.com/upper',
        }),
      );
    });

    it('returns null for an unknown slug', async () => {
      expect(await findLinkRow(env.DB, 'aconn.me', 'nope')).toBeNull();
    });

    it('returns null for a slug on another domain', async () => {
      expect(await findLinkRow(env.DB, 'aconn.me', 'only-vtns')).toBeNull();
    });
  });

  describe('linkRecordFromRow', () => {
    it('maps a minimal row without optional keys', () => {
      expect(linkRecordFromRow(minimalRow())).toEqual({
        v: 1,
        id: 'link-min',
        destination: 'https://example.com/min',
        status: 302,
        ogPassthrough: false,
        createdAt: NOW,
      });
    });

    it('maps utm columns to utm', () => {
      const record = linkRecordFromRow(
        minimalRow({ utm_source: 'linkedin', utm_medium: 'social' }),
      );
      expect(record?.utm).toEqual({ source: 'linkedin', medium: 'social' });
    });

    it('prefers an og override over the fetched value', () => {
      const record = linkRecordFromRow(
        minimalRow({
          og_title: 'Fetched',
          og_title_override: 'Mine',
          og_description: 'D',
        }),
      );
      expect(record?.og).toEqual({ title: 'Mine', description: 'D' });
    });

    it('maps og_passthrough 1 to true', () => {
      expect(
        linkRecordFromRow(minimalRow({ og_passthrough: 1 }))?.ogPassthrough,
      ).toBe(true);
    });

    it('maps every column of a full row', () => {
      expect(
        linkRecordFromRow(
          minimalRow({
            title: 'A title',
            status: 301,
            utm_source: 's',
            utm_medium: 'm',
            utm_campaign: 'c',
            utm_term: 't',
            utm_content: 'x',
            starts_at: '2026-02-01T00:00:00Z',
            expires_at: '2026-03-01T00:00:00Z',
            expired_destination: 'https://example.com/expired',
            og_title: 'ft',
            og_description: 'fd',
            og_image: 'https://example.com/fetched.png',
            og_site_name: 'fs',
            og_title_override: 'ot',
            og_description_override: 'od',
            og_image_override: 'https://example.com/override.png',
            og_site_name_override: 'os',
            og_passthrough: 1,
          }),
        ),
      ).toEqual({
        v: 1,
        id: 'link-min',
        destination: 'https://example.com/min',
        status: 301,
        title: 'A title',
        createdAt: NOW,
        utm: {
          source: 's',
          medium: 'm',
          campaign: 'c',
          term: 't',
          content: 'x',
        },
        startsAt: '2026-02-01T00:00:00Z',
        expiresAt: '2026-03-01T00:00:00Z',
        expiredDestination: 'https://example.com/expired',
        ogPassthrough: true,
        og: {
          title: 'ot',
          description: 'od',
          image: 'https://example.com/override.png',
          siteName: 'os',
        },
      });
    });

    it('falls back to the fetched og image and site name', () => {
      const record = linkRecordFromRow(
        minimalRow({
          og_image: 'https://example.com/fetched.png',
          og_site_name: 'fs',
        }),
      );
      expect(record?.og).toEqual({
        image: 'https://example.com/fetched.png',
        siteName: 'fs',
      });
    });

    it('returns null for a non-http destination', () => {
      expect(
        linkRecordFromRow(minimalRow({ destination: 'ftp://example.com/' })),
      ).toBeNull();
    });

    it('returns null for a start time that is not ISO 8601', () => {
      expect(
        linkRecordFromRow(minimalRow({ starts_at: '2026-01-01 00:00:00' })),
      ).toBeNull();
    });
  });

  describe('findDomainRow and domainRecordFromRow', () => {
    it('maps a not-found domain with a root destination', async () => {
      const row = await findDomainRow(env.DB, 'aconn.me');
      expect(row).not.toBeNull();
      expect(domainRecordFromRow(row as DomainRow)).toEqual({
        v: 1,
        id: 'dom-aconn',
        rootDestination: 'https://example.com/root',
        fallback: { kind: 'not-found' },
      });
    });

    it('maps a redirect domain and normalizes the hostname', async () => {
      const row = await findDomainRow(env.DB, 'VTNS.io.');
      expect(row).not.toBeNull();
      expect(domainRecordFromRow(row as DomainRow)).toEqual({
        v: 1,
        id: 'dom-vtns',
        fallback: { kind: 'redirect', url: 'https://example.com/fallback' },
      });
    });

    it('omits rootDestination when the column is null', () => {
      expect(domainRecordFromRow(domainRow())).toEqual({
        v: 1,
        id: 'dom-x',
        fallback: { kind: 'not-found' },
      });
    });

    it('returns null for a non-http fallback url', () => {
      expect(
        domainRecordFromRow(
          domainRow({
            fallback_kind: 'redirect',
            fallback_url: 'ftp://x.test/',
          }),
        ),
      ).toBeNull();
    });

    it('returns null for an unknown hostname', async () => {
      expect(await findDomainRow(env.DB, 'unknown.test')).toBeNull();
    });
  });
});
