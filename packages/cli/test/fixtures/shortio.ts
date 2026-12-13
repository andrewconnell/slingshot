/** A plain short.io link as the API returns it; override per test. */
export function shortioLink(
  over: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    idString: 'lnk_1',
    id: 'lnk_1',
    path: '7YpFM7',
    displayPath: null,
    originalURL: 'https://www.example.com/post',
    shortURL: 'https://aconn.me/7YpFM7',
    secureShortURL: 'https://aconn.me/7YpFM7',
    createdAt: '2021-03-04T05:06:07.000Z',
    updatedAt: '2021-03-04T05:06:07.000Z',
    archived: false,
    tags: [],
    ...over,
  };
}

/** A plain short.io domain; override per test. */
export function shortioDomain(
  over: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: 101,
    hostname: 'aconn.me',
    caseSensitive: true,
    cloaking: false,
    preventScraping: 'none',
    ...over,
  };
}
