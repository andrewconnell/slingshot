import { BREAKDOWN_DIMENSIONS } from '../../src/history/service';
import { analyticsSqlUrl } from '../../src/rollup/analytics';
import {
  breakdownSql,
  clicksSql,
  notFoundSql,
  type BreakdownDimension,
} from '../../src/rollup/queries';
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

// An `answer` for mockAnalytics with the rows of one day: each roll-up
// query of `day` gets its rows, matched on the exact SQL text, and any
// other query gets []. Answers for several days combine with flatMap.
export function answerDay(
  day: string,
  rows: {
    clicks?: unknown[];
    breakdowns?: Partial<Record<BreakdownDimension, unknown[]>>;
    notFound?: unknown[];
  },
): (sql: string) => unknown[] {
  return (sql) => {
    if (sql === clicksSql(day)) {
      return rows.clicks ?? [];
    }
    for (const dimension of BREAKDOWN_DIMENSIONS) {
      if (sql === breakdownSql(day, dimension)) {
        return rows.breakdowns?.[dimension] ?? [];
      }
    }
    if (sql === notFoundSql(day)) {
      return rows.notFound ?? [];
    }
    return [];
  };
}
