/**
 * A short.io link statistics answer (`GET /statistics/link/<id>` with
 * `period=total&tz=UTC&clicksChartInterval=day`): three days, one of
 * them without clicks, and every breakdown list. Override per test.
 */
export function statsResponse(
  over: { data?: { x: string; y: string }[]; totalClicks?: number } = {},
): Record<string, unknown> {
  return {
    totalClicks: over.totalClicks ?? 7,
    humanClicks: 6,
    clickStatistics: {
      datasets: [
        {
          data: over.data ?? [
            { x: '2024-01-01T00:00:00.000Z', y: '2' },
            { x: '2024-01-02T00:00:00.000Z', y: '0' },
            { x: '2024-01-03T00:00:00.000Z', y: '5' },
          ],
        },
      ],
    },
    country: [
      { country: 'US', countryName: 'United States', score: 4 },
      { country: 'FR', score: 3 },
    ],
    referer: [{ referer: 'news.example.com', score: 2 }],
    browser: [{ browser: 'Chrome', score: 6 }],
    os: [{ os: 'Windows', score: 5 }],
    device: [{ device: 'desktop', score: 7 }],
    city: [{ city: 'Ashburn', score: 2 }],
    social: [],
    utm_source: [],
    utm_medium: [],
    utm_campaign: [],
  };
}
