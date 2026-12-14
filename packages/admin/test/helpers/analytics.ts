import { analyticsSqlUrl } from '../../src/rollup/analytics';
import { mockFetch } from './fetch-mock';

export const TEST_ACCOUNT_ID = '0123456789abcdef0123456789abcdef';

type Route = (req: Request) => Response | Promise<Response>;

// Answers the Analytics Engine SQL API: an array becomes the API's JSON
// body, a Response is returned as is. `queries` holds each SQL body.
export function mockAnalytics(
  answer: (sql: string) => unknown[] | Response,
  extra: Record<string, Route> = {},
): { queries: string[]; calls: Request[] } {
  const queries: string[] = [];
  const { calls } = mockFetch({
    ...extra,
    [`POST ${analyticsSqlUrl(TEST_ACCOUNT_ID)}`]: async (req) => {
      const sql = await req.text();
      queries.push(sql);
      const out = answer(sql);
      return out instanceof Response
        ? out
        : Response.json({ meta: [], data: out, rows: out.length });
    },
  });
  return { queries, calls };
}
