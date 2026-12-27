import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPORT = fileURLToPath(new URL('./report.jq', import.meta.url));
const ORIGIN = 'https://example.test';
const SPEC = 'https://agentdocsspec.com/spec/web/';
const HAVE_JQ = spawnSync('jq', ['--version']).status === 0;
const jqTest: (name: string, fn: () => void) => unknown = HAVE_JQ ? test : (name: string) => test(name, { skip: 'jq is not on PATH' });

const u = (path: string): string => `${ORIGIN}${path}`;
const result = (id: string, category: string, status: string, message: string, details = {}) => ({ id, category, status, message, details });

/**
 * A scan shaped like afdocs 0.21 `check --format json --score` output,
 * covering every status, a single-check category, an unknown category,
 * a message with `|` and a newline, a check failing on 56 pages (over
 * the 50 cap), and a check whose raw pageResults status is an HTTP code.
 */
// reason: a hand-built afdocs scan that tests mutate and delete from freely
type Scan = any;

function scan(): Scan {
  const eventPages = Array.from({ length: 55 }, (_, i) => u(`/events/e${String(i).padStart(2, '0')}/`));
  const parityResults = [
    ...eventPages.map((url) => ({ url, status: 'fail', missingPercent: 90 })),
    { url: u('/articles/a/'), status: 'pass', missingPercent: 0 },
    { url: u('/articles/b/'), status: 'warn', missingPercent: 12 },
  ];
  return {
    url: ORIGIN,
    timestamp: '2026-09-27T12:00:00.000Z',
    testedPages: 58,
    samplingStrategy: 'curated',
    summary: { total: 8, pass: 3, warn: 1, fail: 2, skip: 1, error: 1 },
    results: [
      result('llms-txt-exists', 'content-discoverability', 'pass', 'llms.txt found'),
      result('llms-txt-valid', 'content-discoverability', 'warn', 'Found 2 issues | see list\nsecond line'),
      result('content-negotiation', 'markdown-availability', 'fail', '0/3 pages negotiate'),
      result('page-size-html', 'page-size', 'error', 'fetch failed'),
      result('http-status-codes', 'url-stability', 'pass', 'All pages return proper error codes', {
        pageResults: [{ url: u('/events/e00/'), status: 404, classification: 'correct-error' }],
      }),
      result('markdown-content-parity', 'observability', 'fail', '55 pages missing content', {
        pageResults: parityResults,
      }),
      result('auth-alternative-access', 'authentication', 'skip', 'not applicable'),
      result('brand-new-check', 'brand-new-category', 'pass', 'a category afdocs added later'),
    ],
    urlTags: {},
    scoring: {
      overall: 72,
      grade: 'C',
      categoryScores: {
        'content-discoverability': { score: 88, grade: 'B' },
        'markdown-availability': { score: 0, grade: 'F' },
        'page-size': { score: 50, grade: 'F' },
        'url-stability': { score: 100, grade: 'A+' },
        observability: { score: 40, grade: 'F' },
        authentication: { score: 100, grade: 'A+' },
      },
      diagnostics: [
        { id: 'spa-shell', severity: 'warning', message: 'Some pages look | empty', resolution: 'Render server-side' },
      ],
      resolutions: {
        'llms-txt-valid': 'Fix the llms.txt structure',
        'content-negotiation': 'Serve text/markdown on Accept',
      },
      tagScores: {
        events: {
          score: 40,
          grade: 'F',
          pageCount: 55,
          checks: [
            {
              checkId: 'markdown-content-parity',
              category: 'observability',
              pages: eventPages.map((url) => ({ url, status: 'fail' })),
            },
            {
              checkId: 'http-status-codes',
              category: 'url-stability',
              pages: eventPages.map((url) => ({ url, status: 'pass' })),
            },
          ],
        },
        articles: {
          score: 96,
          grade: 'A',
          pageCount: 2,
          checks: [
            {
              checkId: 'markdown-content-parity',
              category: 'observability',
              pages: [
                { url: u('/articles/a/'), status: 'pass' },
                { url: u('/articles/b/'), status: 'warn' },
              ],
            },
          ],
        },
        courses: {
          score: 100,
          grade: 'A+',
          pageCount: 1,
          checks: [
            {
              checkId: 'markdown-content-parity',
              category: 'observability',
              pages: [{ url: u('/courses/c/'), status: 'pass' }],
            },
          ],
        },
      },
    },
  };
}

function render(
  data: Scan,
  { mode = 'sitemap', cap = 50, output = 'summary' }: { mode?: string; cap?: number | null; output?: string } = {},
): string {
  const res = spawnSync(
    'jq',
    ['-r', '--arg', 'url', `${ORIGIN}/`, '--arg', 'mode', mode, '--argjson', 'cap', JSON.stringify(cap),
      '--arg', 'output', output, '-f', REPORT],
    { input: JSON.stringify(data), encoding: 'utf8' },
  );
  assert.equal(res.status, 0, res.stderr);
  return res.stdout;
}

/** The markdown lines of the table whose header row is `header`. */
function table(md: string, header: string): string[] {
  const lines = md.split('\n');
  const start = lines.indexOf(header);
  assert.notEqual(start, -1, `no table with header ${header}`);
  const rows: string[] = [];
  for (const line of lines.slice(start + 2)) {
    if (!line.startsWith('|')) break;
    rows.push(line);
  }
  return rows;
}

/** Cells of a table row, splitting on pipes that are not escaped. */
const cells = (row: string): string[] => row.split(/(?<!\\)\|/).slice(1, -1).map((c: string) => c.trim());

const CHECKS_HEADER = '| Category | Check | Details |';
const SECTIONS_HEADER = '| Section | Grade | Pages | Not passing |';

jqTest('renders exactly one checks table, three cells on every row', () => {
  const md = render(scan());
  assert.equal(md.split(CHECKS_HEADER).length - 1, 1);
  const rows = table(md, CHECKS_HEADER);
  assert.equal(rows.length, scan().results.length);
  for (const row of rows) assert.equal(cells(row).length, 3, row);
});

jqTest('category cell is linked, graded, and on the first row of its group only', () => {
  const rows = table(render(scan()), CHECKS_HEADER).map(cells);
  assert.equal(
    rows[0][0],
    `[Content Discoverability](${SPEC}content-discoverability/)<br>B - 88%`,
  );
  assert.equal(rows[1][0], '');
  assert.equal(rows[2][0], `[Markdown Availability](${SPEC}markdown-availability/)<br>F - 0%`);
  const filled = rows.filter((r) => r[0] !== '').length;
  assert.equal(filled, 7);
});

jqTest('unknown category is kept, linked by raw id, without a grade line', () => {
  const rows = table(render(scan()), CHECKS_HEADER).map(cells);
  const last = rows.at(-1);
  assert.equal((last as string[])[0], `[brand-new-category](${SPEC}brand-new-category/)`);
});

jqTest('check cell is a status dot plus a spec-anchored link', () => {
  const rows = table(render(scan()), CHECKS_HEADER).map(cells);
  const byId = (id: string): string => (rows.find((r) => (r[1] as string).includes(`[${id}]`)) as string[])[1] as string;
  assert.equal(byId('llms-txt-exists'), `🟢 [llms-txt-exists](${SPEC}content-discoverability/#llms-txt-exists)`);
  assert.ok(byId('llms-txt-valid').startsWith('🟡 '));
  assert.ok(byId('content-negotiation').startsWith('🔴 '));
  assert.ok(byId('auth-alternative-access').startsWith('⚪ '));
  assert.ok(byId('page-size-html').startsWith('⚫ '));
});

jqTest('pipes and newlines in messages are escaped', () => {
  const rows = table(render(scan()), CHECKS_HEADER);
  const row = rows.find((r) => r.includes('llms-txt-valid')) as string;
  assert.ok(row.includes('Found 2 issues \\| see list second line'), row);
});

jqTest('headline shows grade and score, tally uses the dot legend', () => {
  const md = render(scan());
  assert.ok(md.startsWith('**C - 72%**\n'));
  assert.ok(md.includes('_3 🟢 pass · 1 🟡 warn · 2 🔴 fail · 1 ⚪ skip · 1 ⚫ error — 8 checks_'));
});

jqTest('scope note differs by mode', () => {
  assert.match(render(scan(), { mode: 'sitemap' }), /> \*\*Sitemap pages:\*\* 58 pages across 3 sections, from sitemap\.xml/);
  assert.match(render(scan(), { mode: 'custom' }), /> \*\*Custom run:\*\* 58 pages scored using `curated` sampling\./);
});

jqTest('sections table lists every tag, worst first, with non-passing checks', () => {
  const rows = table(render(scan()), SECTIONS_HEADER).map(cells);
  assert.deepEqual(rows.map((r) => r[0]), ['events', 'articles', 'courses']);
  assert.deepEqual(rows[0].slice(0, 3), ['events', 'F - 40%', '55']);
  assert.equal(rows[0][3], `🔴 [markdown-content-parity](${SPEC}observability/#markdown-content-parity)`);
  assert.equal(rows[1][3], `🟡 [markdown-content-parity](${SPEC}observability/#markdown-content-parity)`);
  assert.equal(rows[2][3], '—');
});

jqTest('failing pages are collapsed per check, grouped by section, capped at 50', () => {
  const md = render(scan());
  assert.ok(md.includes('<details><summary>🔴 markdown-content-parity — 56 pages (55 🔴 fail · 1 🟡 warn)</summary>'));
  assert.ok(md.includes('**events (55)**'));
  assert.ok(md.includes('- 🔴 /events/e00/ — 90% missing'));
  assert.ok(md.includes('- 🔴 /events/e49/ — 90% missing'));
  assert.ok(!md.includes('/events/e50/'));
  assert.ok(!md.includes('**articles (1)**'), 'articles group falls past the cap');
  assert.ok(md.includes('_…6 more in the `afdocs-failing-pages.md` artifact_'));
});

jqTest('a single-status check gets no breakdown', () => {
  const data = scan();
  data.scoring.tagScores.articles.checks[0].pages[1].status = 'fail';
  assert.ok(render(data).includes('<details><summary>🔴 markdown-content-parity — 56 pages</summary>'));
});

jqTest('failing pages explain that page dots can be stricter than the check', () => {
  const md = render(scan());
  const at = md.indexOf('### Failing pages');
  assert.match(md.slice(at), /^### Failing pages\n\n_Dots here and under \*\*Sections\*\* are afdocs' per-page status/);
});

jqTest('a raw pageResults HTTP status never lists a page as failing', () => {
  const md = render(scan());
  assert.ok(!md.includes('http-status-codes —'), 'http-status-codes has no failing pages');
});

jqTest('failing-pages output is uncapped and not collapsed', () => {
  const md = render(scan(), { cap: null, output: 'failing-pages' });
  assert.ok(md.startsWith('# Failing pages\n'));
  assert.ok(!md.includes('<details>'));
  assert.ok(md.includes(`## 🔴 [markdown-content-parity](${SPEC}observability/#markdown-content-parity) — 56 pages (55 🔴 fail · 1 🟡 warn)`));
  assert.ok(md.includes('- 🔴 /events/e54/ — 90% missing'));
  assert.ok(md.includes('**articles (1)**'));
  assert.ok(md.includes('- 🟡 /articles/b/ — 12% missing'));
});

jqTest('a scan with no failing pages says so', () => {
  const data = scan();
  for (const t of Object.values(data.scoring.tagScores) as Scan[]) {
    for (const c of t.checks) for (const p of c.pages) p.status = 'pass';
  }
  assert.ok(render(data).includes('_No page-level warnings or failures._'));
  assert.ok(render(data, { cap: null, output: 'failing-pages' }).includes('_No page-level warnings or failures._'));
});

jqTest('an untagged scan omits the sections table and explains the missing page detail', () => {
  const data = scan();
  delete data.scoring.tagScores;
  const md = render(data, { mode: 'custom' });
  assert.ok(!md.includes(SECTIONS_HEADER));
  assert.ok(md.includes('_Per-page detail needs a tagged page list'));
});

jqTest('diagnostics and suggested fixes link and escape', () => {
  const md = render(scan());
  assert.ok(md.includes('- 🟡 **spa-shell** — Some pages look \\| empty<br>↳ _Render server-side_'));
  assert.ok(md.includes(`- [content-negotiation](${SPEC}markdown-availability/#content-negotiation) — Serve text/markdown on Accept`));
});

jqTest('digging deeper names the site package script, not a repo-root one', () => {
  const md = render(scan());
  assert.ok(md.includes(`| Score one page only | \`npm --prefix site run verify:agent-docs -- ${ORIGIN}<path> --sampling none\` |`));
  assert.ok(!md.includes('yarn'));
});
