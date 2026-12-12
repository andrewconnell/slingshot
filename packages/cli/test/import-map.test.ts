import { describe, expect, it } from 'vitest';
import {
  cleanTags,
  cutTitle,
  hrefOf,
  toCreateBody,
  toUpdateBody,
} from '../src/import/map.ts';
import type { ApiLink } from '../src/slingshot/types.ts';
import { parseShortioLink, type ShortioLink } from '../src/shortio/types.ts';
import { shortioLink } from './fixtures/shortio.ts';

function parsed(over: Record<string, unknown> = {}): ShortioLink {
  const link = parseShortioLink(shortioLink(over));
  if (link === null) throw new Error('fixture did not parse');
  return link;
}

const FULL = {
  title: 'Post',
  tags: ['social'],
  utmSource: 'linkedin',
  utmMedium: 'social',
  redirectType: '301',
  expiresAt: 1798761600000,
  expiredURL: 'https://www.example.com/old',
  originalURL: 'https://www.example.com/post?x=1',
};

function ok(link: ShortioLink, og: 'fetch' | 'skip' = 'fetch') {
  const made = toCreateBody(link, 'aconn.me', og);
  if (!made.ok) throw new Error(`skipped: ${made.reason}`);
  return made;
}

/** The ApiLink #4 would hold after creating from a link's body. */
function stored(link: ShortioLink, over: Partial<ApiLink> = {}): ApiLink {
  // reason: JSON test fixture with no schema
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const body = ok(link).body as Record<string, any>;
  return {
    id: 'id-1',
    domain: 'aconn.me',
    slug: body.slug,
    destination: new URL(body.destination).href,
    title: body.title ?? null,
    status: body.status ?? 302,
    tags: [...(body.tags ?? [])].sort(),
    utm: {
      source: body.utm?.source ?? null,
      medium: body.utm?.medium ?? null,
      campaign: body.utm?.campaign ?? null,
      term: body.utm?.term ?? null,
      content: body.utm?.content ?? null,
    },
    expiresAt: body.expiresAt ?? null,
    expiredDestination:
      body.expiredDestination === undefined
        ? null
        : new URL(body.expiredDestination).href,
    source: 'shortio-import',
    shortioId: body.shortioId,
    createdAt: body.createdAt,
    updatedAt: body.createdAt,
    ...over,
  };
}

describe('cleanTags', () => {
  it('trims, drops empties and duplicates, keeps first-seen order', () => {
    expect(cleanTags([' b ', 'a', 'b', '', '  '])).toEqual({
      tags: ['b', 'a'],
      dropped: false,
    });
  });

  it('drops a tag over 64 characters or with a control character', () => {
    expect(cleanTags(['ok', 'x'.repeat(64), 'x'.repeat(65), 'a\tb', 'c\u007f'])).toEqual({
      tags: ['ok', 'x'.repeat(64)],
      dropped: true,
    });
  });

  it('drops past the 20th', () => {
    const many = Array.from({ length: 22 }, (_, i) => `t${i}`);
    const { tags, dropped } = cleanTags(many);
    expect(tags).toEqual(many.slice(0, 20));
    expect(dropped).toBe(true);
    expect(cleanTags(many.slice(0, 20)).dropped).toBe(false);
  });
});

describe('cutTitle', () => {
  it('passes null and short titles through', () => {
    expect(cutTitle(null)).toEqual({ title: null, cut: false });
    expect(cutTitle('x'.repeat(500))).toEqual({
      title: 'x'.repeat(500),
      cut: false,
    });
  });

  it('cuts to 500 code units', () => {
    const cut = cutTitle('x'.repeat(501));
    expect(cut.title).toBe('x'.repeat(500));
    expect(cut.cut).toBe(true);
  });

  it('never splits a surrogate pair', () => {
    const title = `${'x'.repeat(499)}😀tail`;
    const cut = cutTitle(title);
    expect(cut.title).toBe('x'.repeat(499));
    expect(cut.cut).toBe(true);
  });
});

describe('hrefOf', () => {
  it('returns the normalized URL', () => {
    expect(hrefOf('https://WWW.Example.com')).toBe('https://www.example.com/');
  });
});

describe('toCreateBody', () => {
  it('maps a full link', () => {
    const made = ok(parsed(FULL));
    expect(made.body).toEqual({
      domain: 'aconn.me',
      slug: '7YpFM7',
      destination: 'https://www.example.com/post?x=1',
      title: 'Post',
      tags: ['social'],
      utm: { source: 'linkedin', medium: 'social' },
      status: 301,
      expiresAt: '2027-01-01T00:00:00.000Z',
      expiredDestination: 'https://www.example.com/old',
      createdAt: '2021-03-04T05:06:07.000Z',
      source: 'shortio-import',
      shortioId: 'lnk_1',
      template: null,
      openGraph: 'fetch',
    });
    expect(made.warnings).toEqual([]);
    expect(JSON.parse(JSON.stringify(made.body))).toEqual(made.body);
  });

  it('sends openGraph skip when asked', () => {
    expect(ok(parsed(), 'skip').body.openGraph).toBe('skip');
  });

  it('omits every key without a value', () => {
    const { body } = ok(parsed({ title: '' }));
    for (const key of ['title', 'tags', 'utm', 'status', 'expiresAt']) {
      expect(body).not.toHaveProperty(key);
    }
    expect(body).not.toHaveProperty('expiredDestination');
    expect(Object.values(body).filter((v) => v === null)).toEqual([null]);
    expect(body.template).toBeNull();
  });

  it('omits createdAt when short.io has none', () => {
    expect(ok(parsed({ createdAt: null })).body).not.toHaveProperty(
      'createdAt',
    );
  });

  it('keeps the case of displayPath', () => {
    expect(ok(parsed({ path: 'my-link', displayPath: 'My-Link' })).body.slug).toBe(
      'My-Link',
    );
  });

  it('drops an expired URL without an expiry and says so', () => {
    const made = ok(parsed({ expiredURL: 'https://www.example.com/old' }));
    expect(made.body).not.toHaveProperty('expiredDestination');
    expect(made.warnings).toEqual(['expired-url-without-expiry']);
  });

  it('imports a cloaked link with a warning', () => {
    const made = ok(parsed({ cloaking: true }));
    expect(made.warnings).toEqual(['cloaking']);
  });

  it('cuts a long title and warns', () => {
    const made = ok(parsed({ title: 'x'.repeat(501) }));
    expect(made.body.title).toBe('x'.repeat(500));
    expect(made.warnings).toEqual(['title-truncated']);
  });

  it('cleans tags and warns when it drops any', () => {
    const extra = Array.from({ length: 21 }, (_, i) => `t${i}`);
    const made = ok(
      parsed({
        tags: [' social ', 'social', '', 'x'.repeat(65), 'a\tb', ...extra],
      }),
    );
    const tags = made.body.tags as string[];
    expect(tags[0]).toBe('social');
    expect(tags).toHaveLength(20);
    expect(tags).not.toContain('a\tb');
    expect(made.warnings).toEqual(['tags-dropped']);
  });

  it.each([
    [{ path: null }, 'no-slug'],
    [{ path: 'a/b' }, 'invalid-slug'],
    [{ path: 'abc+' }, 'invalid-slug'],
    [{ originalURL: 'ftp://x.test/' }, 'destination-not-http'],
    [{ expiresAt: 'next week' }, 'unparsable-date'],
    [{ createdAt: 'yesterday' }, 'unparsable-date'],
    [{ hasPassword: true }, 'password'],
    [{ pageType: 4 }, 'special-page'],
  ])('skips %j as %s', (over, reason) => {
    expect(toCreateBody(parsed(over), 'aconn.me', 'fetch')).toEqual({
      ok: false,
      reason,
    });
  });

  it('checks the reasons in order', () => {
    const all = {
      originalURL: 'ftp://x.test/',
      expiresAt: 'next week',
      hasPassword: true,
      pageType: 4,
    };
    const reasonOf = (over: Record<string, unknown>) =>
      (toCreateBody(parsed(over), 'aconn.me', 'fetch') as { reason: string })
        .reason;
    expect(reasonOf({ ...all, path: 'a/b' })).toBe('invalid-slug');
    expect(reasonOf(all)).toBe('destination-not-http');
    expect(reasonOf({ ...all, originalURL: 'https://x.test/' })).toBe(
      'unparsable-date',
    );
    expect(
      reasonOf({ ...all, originalURL: 'https://x.test/', expiresAt: null }),
    ).toBe('password');
  });

  it('keeps the skip features out of the warnings', () => {
    // a link built by hand with a skip feature still imports nothing
    const link = { ...parsed(), features: ['archived' as const] };
    expect(ok(link).warnings).toEqual(['archived']);
  });
});

describe('toUpdateBody', () => {
  it('is null for a link built from the same values', () => {
    const link = parsed(FULL);
    expect(toUpdateBody(link, stored(link), 'fetch')).toBeNull();
    const plain = parsed();
    expect(toUpdateBody(plain, stored(plain), 'fetch')).toBeNull();
  });

  it('compares normalized values', () => {
    const link = parsed({
      originalURL: 'https://WWW.Example.com/café?q=a b',
      expiresAt: 1798761600000,
      expiredURL: 'https://WWW.Example.com/old path',
    });
    const existing = stored(link, {
      destination: new URL('https://WWW.Example.com/café?q=a b').href,
      expiredDestination: new URL('https://WWW.Example.com/old path').href,
    });
    expect(toUpdateBody(link, existing, 'fetch')).toBeNull();
  });

  it('sends a changed destination, with openGraph skip on --og skip', () => {
    const link = parsed();
    const existing = stored(link, { destination: 'https://www.example.com/old' });
    expect(toUpdateBody(link, existing, 'fetch')).toEqual({
      destination: 'https://www.example.com/post',
    });
    expect(toUpdateBody(link, existing, 'skip')).toEqual({
      destination: 'https://www.example.com/post',
      openGraph: 'skip',
    });
  });

  it('sends a changed slug', () => {
    const link = parsed();
    expect(toUpdateBody(link, stored(link, { slug: 'old' }), 'fetch')).toEqual({
      slug: '7YpFM7',
    });
    expect(
      toUpdateBody({ ...link, slug: null }, stored(link), 'fetch'),
    ).toBeNull();
  });

  it('cleans tags before comparing', () => {
    const link = parsed({ tags: [' a ', 'a'] });
    expect(
      toUpdateBody(link, stored(link, { tags: ['a'] }), 'fetch'),
    ).toBeNull();
  });

  it('ignores tag order', () => {
    const link = parsed({ tags: ['a', 'B'] });
    expect(toUpdateBody(link, stored(link, { tags: ['B', 'a'] }), 'fetch')).toBeNull();
    const reordered = parsed({ tags: ['b', 'a'] });
    expect(
      toUpdateBody(reordered, stored(reordered, { tags: ['a', 'b'] }), 'fetch'),
    ).toBeNull();
  });

  it('sends changed tags', () => {
    const link = parsed({ tags: ['a', 'b'] });
    expect(toUpdateBody(link, stored(link, { tags: ['a'] }), 'fetch')).toEqual({
      tags: ['a', 'b'],
    });
    expect(toUpdateBody(link, stored(link, { tags: ['a', 'c'] }), 'fetch')).toEqual(
      { tags: ['a', 'b'] },
    );
  });

  it('clears a removed utm key with null', () => {
    const link = parsed({ utmSource: 'linkedin' });
    const existing = stored(parsed({ utmSource: 'linkedin', utmMedium: 'social' }));
    expect(toUpdateBody(link, existing, 'fetch')).toEqual({
      utm: { medium: null },
    });
  });

  it('sets a changed utm key', () => {
    const link = parsed({ utmCampaign: 'new' });
    expect(toUpdateBody(link, stored(parsed()), 'fetch')).toEqual({
      utm: { campaign: 'new' },
    });
    expect(
      toUpdateBody(link, stored(parsed({ utmCampaign: 'old' })), 'fetch'),
    ).toEqual({ utm: { campaign: 'new' } });
  });

  it('clears the expiry and the expired destination together', () => {
    const existing = stored(
      parsed({ expiresAt: 1798761600000, expiredURL: 'https://www.example.com/old' }),
    );
    expect(toUpdateBody(parsed(), existing, 'fetch')).toEqual({
      expiresAt: null,
      expiredDestination: null,
    });
    // an expired URL short.io keeps without an expiry is not sent
    expect(
      toUpdateBody(
        parsed({ expiredURL: 'https://www.example.com/old' }),
        existing,
        'fetch',
      ),
    ).toEqual({ expiresAt: null, expiredDestination: null });
  });

  it('sends a changed expiry', () => {
    const link = parsed({ expiresAt: 1798761600000 });
    expect(toUpdateBody(link, stored(parsed()), 'fetch')).toEqual({
      expiresAt: '2027-01-01T00:00:00.000Z',
    });
  });

  it('survives an expired URL that does not parse', () => {
    const link = parsed({ expiresAt: 1798761600000, expiredURL: 'not a url' });
    const existing = stored(parsed({ expiresAt: 1798761600000 }));
    expect(toUpdateBody(link, existing, 'fetch')).toEqual({
      expiredDestination: 'not a url',
    });
    expect(
      toUpdateBody(link, { ...existing, expiredDestination: 'not a url' }, 'fetch'),
    ).toBeNull();
  });

  it('treats an empty title as none', () => {
    const link = parsed({ title: '' });
    expect(toUpdateBody(link, stored(link, { title: '' }), 'fetch')).toBeNull();
    expect(toUpdateBody(link, stored(link, { title: null }), 'fetch')).toBeNull();
  });

  it('sends a changed or cleared title', () => {
    expect(
      toUpdateBody(parsed({ title: 'New' }), stored(parsed({ title: 'Old' })), 'fetch'),
    ).toEqual({ title: 'New' });
    expect(
      toUpdateBody(parsed(), stored(parsed({ title: 'Old' })), 'fetch'),
    ).toEqual({ title: null });
  });

  it('compares the cut title', () => {
    const link = parsed({ title: 'x'.repeat(600) });
    expect(toUpdateBody(link, stored(link), 'fetch')).toBeNull();
  });

  it('compares a missing redirectType as 302', () => {
    const link = parsed();
    expect(toUpdateBody(link, stored(link, { status: 302 }), 'fetch')).toBeNull();
    expect(toUpdateBody(link, stored(link, { status: 301 }), 'fetch')).toEqual({
      status: 302,
    });
  });

  it('never sends the create-only keys', () => {
    const link = parsed(FULL);
    const existing = stored(link, {
      destination: 'https://other.example/',
      title: 'x',
      tags: [],
      status: 308,
    });
    const body = toUpdateBody(link, existing, 'skip') as Record<string, unknown>;
    for (const key of ['createdAt', 'source', 'shortioId', 'domain', 'template']) {
      expect(body).not.toHaveProperty(key);
    }
  });
});
