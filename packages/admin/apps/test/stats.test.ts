import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolOutcome } from '../shared/bridge';
import { type ActionContext, mountView } from '../shared/mount';
import { type Bucket, bucketDays, cutoverMarks, renderChart } from '../stats/chart';
import { initialState, isDay, parseStats, type State, subjectArgs } from '../stats/model';
import { statsView } from '../stats/view';
import { fakeBridge, flush } from './helpers/fake-bridge';

const UNEXPECTED = 'The tool returned an unexpected result.';
const LINK_ID = '7f1c2a4e-0000-4000-8000-000000000001';

function plusDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

function noBreakdowns(): Record<string, unknown> {
  return { country: [], referrer_host: [], browser: [], os: [], device_class: [] };
}

// A get_stats result for one link over January 2027.
function statsData(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    subject: { kind: 'link', id: LINK_ID, shortUrl: 'https://aconn.me/Promo' },
    from: '2027-01-01',
    to: '2027-01-30',
    totals: { clicks: 17, edge: 9, shortio: 8 },
    daily: [
      { date: '2027-01-02', edge: 0, shortio: 8 },
      { date: '2027-01-12', edge: 9, shortio: 0 },
    ],
    cutovers: [{ domain: 'aconn.me', date: '2027-01-12' }],
    breakdowns: {
      ...noBreakdowns(),
      country: [
        { value: 'US', clicks: 6 },
        { value: 'DE', clicks: 3 },
      ],
      referrer_host: [{ value: '', clicks: 2 }],
    },
    importedBreakdowns: { ...noBreakdowns(), browser: [{ value: 'Firefox', clicks: 8 }] },
    ...over,
  };
}

function ok(data: Record<string, unknown>): ToolOutcome {
  return { ok: true, data };
}

const app = (): HTMLElement => document.getElementById('app') as HTMLElement;

function chartOf(markup: { __html: string }): HTMLElement {
  const box = document.createElement('div');
  box.innerHTML = markup.__html;
  return box;
}

async function shown(data: Record<string, unknown> = statsData()) {
  const bridge = fakeBridge();
  const view = mountView(document, bridge, statsView);
  await flush();
  bridge.emitResult(ok(data));
  return { bridge, view };
}

function rangeForm(): HTMLFormElement {
  return app().querySelector('form[data-action="range"]') as HTMLFormElement;
}

function setRange(from: string, to: string): void {
  (rangeForm().querySelector('input[name="from"]') as HTMLInputElement).value = from;
  (rangeForm().querySelector('input[name="to"]') as HTMLInputElement).value = to;
}

function showButton(): HTMLButtonElement {
  return rangeForm().querySelector('button[type="submit"]') as HTMLButtonElement;
}

beforeEach(() => {
  document.body.innerHTML = '<main id="app"></main>';
});

describe('bucketDays', () => {
  it('gives one bucket per day up to 180 days, a missing day as zeros', () => {
    const buckets = bucketDays(
      [
        { date: '2027-01-01', edge: 1, shortio: 2 },
        { date: '2027-01-03', edge: 4, shortio: 0 },
      ],
      '2027-01-01',
      '2027-01-30',
    );
    expect(buckets).toHaveLength(30);
    expect(buckets.slice(0, 3)).toEqual([
      { start: '2027-01-01', end: '2027-01-01', edge: 1, shortio: 2 },
      { start: '2027-01-02', end: '2027-01-02', edge: 0, shortio: 0 },
      { start: '2027-01-03', end: '2027-01-03', edge: 4, shortio: 0 },
    ]);
    expect(buckets.at(-1)).toEqual({ start: '2027-01-30', end: '2027-01-30', edge: 0, shortio: 0 });
  });

  it('groups 3660 days into 175 buckets of 21 days, the last shorter, sums kept', () => {
    const from = '2017-01-01';
    const to = plusDays(from, 3659);
    const daily = Array.from({ length: 3660 }, (_, i) => ({
      date: plusDays(from, i),
      edge: 1,
      shortio: i % 7 === 0 ? 2 : 0,
    }));
    const buckets = bucketDays(daily, from, to);
    expect(buckets).toHaveLength(175);
    expect(buckets[0]).toMatchObject({ start: from, end: plusDays(from, 20), edge: 21 });
    expect(buckets[1]).toMatchObject({ start: plusDays(from, 21), end: plusDays(from, 41) });
    expect(buckets.at(-1)).toMatchObject({ start: plusDays(from, 3654), end: to, edge: 6 });
    const sum = (key: 'edge' | 'shortio') =>
      buckets.reduce((total, bucket) => total + bucket[key], 0);
    expect(sum('edge')).toBe(3660);
    expect(sum('shortio')).toBe(daily.reduce((total, day) => total + day.shortio, 0));
  });

  it('keeps 180 days as 180 bars and makes 181 days 91 bars of 2', () => {
    expect(bucketDays([], '2027-01-01', plusDays('2027-01-01', 179))).toHaveLength(180);
    const buckets = bucketDays([], '2027-01-01', plusDays('2027-01-01', 180));
    expect(buckets).toHaveLength(91);
    expect(buckets.at(-1)).toMatchObject({ start: '2027-06-30', end: '2027-06-30' });
  });

  it('takes a smaller bar limit', () => {
    const buckets = bucketDays([], '2027-01-01', '2027-01-30', 10);
    expect(buckets.map((b) => b.start)).toEqual(
      Array.from({ length: 10 }, (_, i) => plusDays('2027-01-01', i * 3)),
    );
  });

  it('ignores days outside the range', () => {
    const buckets = bucketDays(
      [
        { date: '2026-12-31', edge: 5, shortio: 5 },
        { date: '2027-01-02', edge: 5, shortio: 5 },
      ],
      '2027-01-01',
      '2027-01-01',
    );
    expect(buckets).toEqual([{ start: '2027-01-01', end: '2027-01-01', edge: 0, shortio: 0 }]);
  });

  it('ignores the day after the range when the last bucket is shorter', () => {
    const from = '2027-01-01';
    const to = plusDays(from, 180);
    const buckets = bucketDays(
      [
        { date: to, edge: 1, shortio: 2 },
        { date: plusDays(from, 181), edge: 5, shortio: 5 },
      ],
      from,
      to,
    );
    expect(buckets).toHaveLength(91);
    expect(buckets.at(-1)).toEqual({ start: to, end: to, edge: 1, shortio: 2 });
  });
});

describe('cutoverMarks', () => {
  const buckets = bucketDays([], '2027-01-01', '2027-01-30', 10);

  it('marks the bucket that holds the date', () => {
    expect(cutoverMarks(buckets, [{ domain: 'aconn.me', date: '2027-01-11' }])).toEqual([
      { index: 3, domain: 'aconn.me', date: '2027-01-11' },
    ]);
    expect(
      cutoverMarks(buckets, [
        { domain: 'a.example.net', date: '2027-01-01' },
        { domain: 'b.example.net', date: '2027-01-30' },
      ]).map((m) => m.index),
    ).toEqual([0, 9]);
  });

  it('leaves out a date outside the buckets', () => {
    expect(
      cutoverMarks(buckets, [
        { domain: 'aconn.me', date: '2026-12-31' },
        { domain: 'aconn.me', date: '2027-01-31' },
      ]),
    ).toEqual([]);
    expect(cutoverMarks([], [{ domain: 'aconn.me', date: '2027-01-11' }])).toEqual([]);
  });
});

describe('renderChart', () => {
  const buckets: Bucket[] = [
    { start: '2027-01-01', end: '2027-01-03', edge: 6, shortio: 4 },
    { start: '2027-01-04', end: '2027-01-06', edge: 5, shortio: 0 },
    { start: '2027-01-07', end: '2027-01-08', edge: 0, shortio: 0 },
  ];

  it('draws one group per bucket, short.io under edge, scaled to the largest total', () => {
    const box = chartOf(renderChart(buckets, []));
    const svg = box.querySelector('svg') as SVGElement;
    expect(svg.getAttribute('role')).toBe('img');
    expect(svg.getAttribute('aria-label')).toBe('Clicks per day from 2027-01-01 to 2027-01-08');
    expect(svg.getAttribute('viewBox')).toBe('0 0 640 200');
    const groups = [...box.querySelectorAll('svg > g')];
    expect(groups).toHaveLength(3);
    expect(groups.map((g) => g.querySelector('title')?.textContent)).toEqual([
      '2027-01-01 to 2027-01-03: 6 edge, 4 short.io',
      '2027-01-04 to 2027-01-06: 5 edge, 0 short.io',
      '2027-01-07 to 2027-01-08: 0 edge, 0 short.io',
    ]);
    const rects = (g: Element) =>
      [...g.querySelectorAll('rect')].map((r) => ({
        cls: r.getAttribute('class'),
        y: Number(r.getAttribute('y')),
        height: Number(r.getAttribute('height')),
      }));
    const [first, second, third] = groups.map(rects);
    expect(first?.map((r) => r.cls)).toEqual(['bar-shortio', 'bar-edge']);
    // the largest bucket fills the plot (196 high below a 4 high margin)
    const [shortio, edge] = first!;
    expect(shortio!.height + edge!.height).toBeCloseTo(196, 1);
    expect(edge!.y).toBeCloseTo(4, 1);
    expect(shortio!.y + shortio!.height).toBe(200);
    expect(shortio!.height / edge!.height).toBeCloseTo(4 / 6, 2);
    expect(second![1]!.height).toBeCloseTo(98, 1);
    expect(third!.map((r) => r.height)).toEqual([0, 0]);
  });

  it('scales an all-zero chart to 1 click', () => {
    const box = chartOf(renderChart([{ start: '2027-01-01', end: '2027-01-01', edge: 0, shortio: 0 }], []));
    const heights = [...box.querySelectorAll('rect')].map((r) => r.getAttribute('height'));
    expect(heights).toEqual(['0', '0']);
  });

  it('draws a cutover line per mark at the bucket centre, with escaped text', () => {
    const box = chartOf(
      renderChart(
        buckets,
        [
          { index: 0, domain: 'aconn.me', date: '2027-01-02' },
          { index: 2, domain: '<b>x</b>', date: '2027-01-07' },
        ],
        600,
      ),
    );
    const lines = [...box.querySelectorAll('line.cutover')];
    expect(lines).toHaveLength(2);
    expect(lines.map((l) => [l.getAttribute('x1'), l.getAttribute('x2')])).toEqual([
      ['100', '100'],
      ['500', '500'],
    ]);
    expect(lines.map((l) => l.getAttribute('y2'))).toEqual(['200', '200']);
    const texts = [...box.querySelectorAll('text')];
    expect(texts.map((t) => t.textContent)).toEqual([
      'short.io → Slingshot, aconn.me, 2027-01-02',
      'short.io → Slingshot, <b>x</b>, 2027-01-07',
    ]);
    // labels stay inside the chart: left half anchors at the start
    expect(texts.map((t) => t.getAttribute('text-anchor'))).toEqual(['start', 'end']);
    expect(box.querySelector('b')).toBeNull();
    // each label gets its own line above the plot
    expect(new Set(texts.map((t) => t.getAttribute('y'))).size).toBe(2);
  });

  it('labels at most 3 lines, the last one +N more, and keeps every bar and line', () => {
    const marks = ['a', 'b', 'c', 'd', 'e'].map((name, index) => ({
      index: index % 3,
      domain: `${name}.example.net`,
      date: '2027-01-02',
    }));
    const box = chartOf(renderChart(buckets, marks, 600));
    expect([...box.querySelectorAll('text')].map((t) => t.textContent)).toEqual([
      'short.io → Slingshot, a.example.net, 2027-01-02',
      'short.io → Slingshot, b.example.net, 2027-01-02',
      '+3 more cutovers',
    ]);
    const texts = [...box.querySelectorAll('text')];
    expect(texts.map((t) => t.getAttribute('y'))).toEqual(['14', '26', '38']);
    // the +N more label sits at the first unlabelled mark
    expect(texts[2]?.getAttribute('x')).toBe('500');
    expect(texts[2]?.getAttribute('text-anchor')).toBe('end');
    const lines = [...box.querySelectorAll('line.cutover')];
    expect(lines).toHaveLength(5);
    // unlabelled lines start at the top of the plot (3 lines below a 4 high margin)
    expect(lines.map((l) => l.getAttribute('y1'))).toEqual(['16', '28', '40', '40', '40']);
    const groups = [...box.querySelectorAll('svg > g')];
    expect(groups).toHaveLength(3);
    // the largest bucket fills the plot, which stays 160 high
    const heights = [...(groups[0] as Element).querySelectorAll('rect')].map((r) =>
      Number(r.getAttribute('height')),
    );
    expect(heights[0]! + heights[1]!).toBeCloseTo(160, 1);
    for (const rect of box.querySelectorAll('rect')) {
      expect(Number(rect.getAttribute('height'))).toBeGreaterThanOrEqual(0);
    }
  });

  it('labels 3 marks without a +N more line', () => {
    const marks = [0, 1, 2].map((index) => ({ index, domain: `d${index}.example.net`, date: '2027-01-02' }));
    const texts = [...chartOf(renderChart(buckets, marks)).querySelectorAll('text')];
    expect(texts.map((t) => t.textContent)).toEqual([
      'short.io → Slingshot, d0.example.net, 2027-01-02',
      'short.io → Slingshot, d1.example.net, 2027-01-02',
      'short.io → Slingshot, d2.example.net, 2027-01-02',
    ]);
  });

  it('says so when there are no buckets', () => {
    expect(chartOf(renderChart([], [])).textContent).toBe('No days to chart.');
  });
});

describe('isDay', () => {
  it.each(['2027-01-01', '2024-02-29', '0000-01-01'])('accepts %s', (day) => {
    expect(isDay(day)).toBe(true);
  });

  it.each(['2027-02-30', '2027-13-01', '2027-1-01', ' 2027-01-01', '', 20270101, null])(
    'refuses %j',
    (day) => {
      expect(isDay(day)).toBe(false);
    },
  );
});

describe('parseStats', () => {
  it('reads a get_stats result', () => {
    const parsed = parseStats(statsData());
    expect(parsed).toEqual(statsData());
  });

  it.each([
    { kind: 'tag', name: 'launch' },
    { kind: 'domain', hostname: 'aconn.me' },
  ])('reads a $kind subject', (subject) => {
    expect(parseStats(statsData({ subject }))?.subject).toEqual(subject);
  });

  it.each([
    ['a subject that is not an object', { subject: 'x' }],
    ['an unknown subject kind', { subject: { kind: 'account', id: 'x' } }],
    ['a link subject without a short URL', { subject: { kind: 'link', id: LINK_ID } }],
    ['a tag subject without a name', { subject: { kind: 'tag' } }],
    ['a domain subject without a hostname', { subject: { kind: 'domain', hostname: 3 } }],
    ['a bad from', { from: '2027-02-30' }],
    ['a bad to', { to: null }],
    ['from after to', { from: '2027-02-01' }],
    ['totals not an object', { totals: [] }],
    ['a total that is not a number', { totals: { clicks: 1, edge: '1', shortio: 0 } }],
    ['daily not an array', { daily: {} }],
    ['a day that is not an object', { daily: [1] }],
    ['a day with a bad date', { daily: [{ date: 'x', edge: 0, shortio: 0 }] }],
    ['a day without counts', { daily: [{ date: '2027-01-02', edge: 0 }] }],
    ['no cutovers', { cutovers: undefined }],
    ['a cutover with a bad date', { cutovers: [{ domain: 'aconn.me', date: '' }] }],
    ['a cutover without a domain', { cutovers: [{ date: '2027-01-02' }] }],
    ['breakdowns not an object', { breakdowns: null }],
    ['a missing dimension', { breakdowns: { country: [] } }],
    ['a breakdown row without clicks', { breakdowns: { ...noBreakdowns(), os: [{ value: 'Mac' }] } }],
    [
      'a breakdown row without a value',
      { importedBreakdowns: { ...noBreakdowns(), os: [{ clicks: 1 }] } },
    ],
  ])('refuses %s', (_name, over) => {
    expect(parseStats(statsData(over))).toBeNull();
  });
});

describe('subjectArgs', () => {
  it('names the subject as get_stats takes it', () => {
    expect(subjectArgs({ kind: 'link', id: LINK_ID, shortUrl: 'https://aconn.me/x' })).toEqual({
      link: LINK_ID,
    });
    expect(subjectArgs({ kind: 'tag', name: 'launch' })).toEqual({ tag: 'launch' });
    expect(subjectArgs({ kind: 'domain', hostname: 'aconn.me' })).toEqual({ domain: 'aconn.me' });
  });
});

describe('stats view', () => {
  it('waits for the statistics', () => {
    mountView(document, fakeBridge(), statsView);
    expect(app().textContent?.trim()).toBe('Waiting for the statistics.');
  });

  it('renders the chart, the totals, the range form and the tables', async () => {
    await shown();
    expect(app().querySelector('h1')?.textContent).toBe('https://aconn.me/Promo');
    expect(app().querySelector('a')).toBeNull();
    expect(app().textContent).toContain('17 clicks (edge 9, short.io 8)');
    expect((rangeForm().querySelector('input[name="from"]') as HTMLInputElement).value).toBe(
      '2027-01-01',
    );
    const to = rangeForm().querySelector('input[name="to"]') as HTMLInputElement;
    expect([to.type, to.value, to.required]).toEqual(['date', '2027-01-30', true]);
    expect(showButton().textContent).toBe('Show');
    expect(app().querySelectorAll('svg > g')).toHaveLength(30);
    const line = app().querySelectorAll('line.cutover');
    expect(line).toHaveLength(1);
    expect(app().querySelector('text')?.textContent).toBe(
      'short.io → Slingshot, aconn.me, 2027-01-12',
    );
    expect(app().querySelector('.legend')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'Edge · short.io · ┆ short.io cutover',
    );
    const headings = [...app().querySelectorAll('h2')].map((h) => h.textContent);
    expect(headings).toEqual([
      'Top values, 2027-01-01 to 2027-01-30',
      'Imported from short.io (whole period)',
    ]);
    const tables = [...app().querySelectorAll('table')].map((table) =>
      [...table.querySelectorAll('tr')].map((tr) =>
        [...tr.querySelectorAll('th, td')].map((cell) => cell.textContent),
      ),
    );
    expect(tables).toEqual([
      [
        ['Country', 'Clicks'],
        ['US', '6'],
        ['DE', '3'],
      ],
      [
        ['Referrer', 'Clicks'],
        ['—', '2'],
      ],
      [
        ['Browser', 'Clicks'],
        ['Firefox', '8'],
      ],
    ]);
    // the range form submits through a submit button; no action button lacks a type
    for (const el of app().querySelectorAll('button[data-action]')) {
      expect(el.getAttribute('type')).toBe('button');
    }
  });

  it('heads a tag and a domain, says 1 click, and leaves out empty tables and the cutover legend', async () => {
    await shown(
      statsData({
        subject: { kind: 'tag', name: 'launch' },
        totals: { clicks: 1, edge: 1, shortio: 0 },
        cutovers: [{ domain: 'aconn.me', date: '2026-12-01' }],
        breakdowns: noBreakdowns(),
        importedBreakdowns: noBreakdowns(),
      }),
    );
    expect(app().querySelector('h1')?.textContent).toBe('Tag launch');
    expect(app().textContent).toContain('1 click (edge 1, short.io 0)');
    expect(app().querySelector('line.cutover')).toBeNull();
    expect(app().querySelector('.legend')?.textContent).not.toContain('cutover');
    expect(app().querySelector('h2')).toBeNull();
    expect(app().querySelector('table')).toBeNull();
    await shown(statsData({ subject: { kind: 'domain', hostname: 'aconn.me' } }));
    expect(app().querySelector('h1')?.textContent).toBe('aconn.me');
  });

  it('renders hostile values as text', async () => {
    const hostile = '<img src=x onerror=alert(1)>';
    await shown(
      statsData({
        subject: { kind: 'link', id: LINK_ID, shortUrl: hostile },
        cutovers: [{ domain: hostile, date: '2027-01-12' }],
        breakdowns: { ...noBreakdowns(), referrer_host: [{ value: `"${hostile}`, clicks: 1 }] },
      }),
    );
    expect(app().querySelector('img')).toBeNull();
    expect(app().querySelector('h1')?.textContent).toBe(hostile);
    expect(app().querySelector('td')?.textContent).toBe(`"${hostile}`);
  });

  it('shows a tool error and an unexpected result', async () => {
    const bridge = fakeBridge();
    mountView(document, bridge, statsView);
    await flush();
    bridge.emitResult({ ok: false, code: 'not_found', message: 'No such link.' });
    expect(app().querySelector('.error')?.textContent).toBe('No such link.');
    bridge.emitResult(ok({ from: '2027-01-01' }));
    expect(app().querySelector('.error')?.textContent).toBe(UNEXPECTED);
    expect(app().querySelector('svg')).toBeNull();
  });

  it('re-reads get_stats for a new range and renders the answer', async () => {
    const { bridge, view } = await shown();
    let answer: (outcome: ToolOutcome) => void = () => {};
    bridge.callTool.mockImplementation(
      () => new Promise<ToolOutcome>((resolve) => (answer = resolve)),
    );
    setRange('2027-01-01', '2027-01-31');
    showButton().click();
    await flush();
    expect(bridge.callTool).toHaveBeenCalledTimes(1);
    expect(bridge.callTool).toHaveBeenCalledWith('get_stats', {
      link: LINK_ID,
      from: '2027-01-01',
      to: '2027-01-31',
    });
    // while loading: the typed range stays and the button waits
    expect(showButton().disabled).toBe(true);
    expect(showButton().textContent).toBe('Loading…');
    expect((rangeForm().querySelector('input[name="to"]') as HTMLInputElement).value).toBe(
      '2027-01-31',
    );
    // a second submit while loading sends nothing
    rangeForm().dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();
    expect(bridge.callTool).toHaveBeenCalledTimes(1);
    answer(
      ok(
        statsData({
          to: '2027-01-31',
          totals: { clicks: 3, edge: 3, shortio: 0 },
          daily: [{ date: '2027-01-31', edge: 3, shortio: 0 }],
        }),
      ),
    );
    await flush();
    expect(app().textContent).toContain('3 clicks (edge 3, short.io 0)');
    expect(app().querySelectorAll('svg > g')).toHaveLength(31);
    expect(showButton().disabled).toBe(false);
    expect(view.state().range).toEqual({ from: '2027-01-01', to: '2027-01-31' });
  });

  it('re-reads a tag by name', async () => {
    const { bridge } = await shown(statsData({ subject: { kind: 'tag', name: 'launch' } }));
    setRange('2026-12-01', '2026-12-31');
    showButton().click();
    await flush();
    expect(bridge.callTool).toHaveBeenCalledWith('get_stats', {
      tag: 'launch',
      from: '2026-12-01',
      to: '2026-12-31',
    });
  });

  it('shows an error answer and keeps the old chart and the typed range', async () => {
    const { bridge } = await shown();
    bridge.callTool.mockResolvedValue({
      ok: false,
      code: 'invalid_range',
      message: 'from must not be after to.',
    });
    setRange('2027-02-01', '2027-01-01');
    showButton().click();
    await flush();
    expect(app().querySelector('.error')?.textContent).toBe('from must not be after to.');
    expect(app().textContent).toContain('17 clicks (edge 9, short.io 8)');
    expect(app().querySelectorAll('svg > g')).toHaveLength(30);
    expect((rangeForm().querySelector('input[name="from"]') as HTMLInputElement).value).toBe(
      '2027-02-01',
    );
    expect(showButton().disabled).toBe(false);
  });

  it('asks for both dates before calling', async () => {
    const { bridge } = await shown();
    setRange('', '2027-01-31');
    // a submit that skips the browser's own required check
    rangeForm().dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await flush();
    expect(bridge.callTool).not.toHaveBeenCalled();
    expect(app().querySelector('.error')?.textContent).toBe('Enter a start and an end date.');
    expect(app().querySelector('svg')).not.toBeNull();
  });

  it('reads a form without the date fields as empty dates', async () => {
    const bridge = fakeBridge();
    const set = vi.fn();
    const stats = parseStats(statsData());
    const state: State = { ...initialState, stats, range: { from: '2027-01-01', to: '2027-01-30' } };
    await statsView.actions.range!({ state, element: document.body, form: {}, bridge, set });
    expect(bridge.callTool).not.toHaveBeenCalled();
    expect(set).toHaveBeenCalledWith({
      ...state,
      range: { from: '', to: '' },
      error: 'Enter a start and an end date.',
    });
  });

  it('does nothing on range before any statistics arrived', async () => {
    const bridge = fakeBridge();
    const set = vi.fn();
    const ctx: ActionContext<State> = {
      state: initialState,
      element: document.body,
      form: { from: '2027-01-01', to: '2027-01-31' },
      bridge,
      set,
    };
    await statsView.actions.range!(ctx);
    expect(bridge.callTool).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
  });
});
