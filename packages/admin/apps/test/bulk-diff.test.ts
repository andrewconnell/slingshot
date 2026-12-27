import { beforeEach, describe, expect, it } from 'vitest';
import type { ToolOutcome } from '../shared/bridge';
import { mountView } from '../shared/mount';
import {
  CONFIRM_TIMEOUT_MS,
  confirmCount,
  initialState,
  parsePlan,
  parseResult,
  type State,
  withConfirmOutcome,
  withToolResult,
} from '../bulk-diff/model';
import { bulkDiffView } from '../bulk-diff/view';
import { type FakeBridge, fakeBridge, flush } from './helpers/fake-bridge';

const UNEXPECTED = 'The tool returned an unexpected result.';
const PLAN_ID = '5b0e6f2a-0000-4000-8000-000000000001';
const DIGEST = 'a'.repeat(64);
const EXPIRES = '2026-12-13T12:15:00.000Z';
const L1 = '7f1c2a4e-0000-4000-8000-000000000001';
const L2 = '7f1c2a4e-0000-4000-8000-000000000002';
const L3 = '7f1c2a4e-0000-4000-8000-000000000003';
const HOSTILE = '<img src=x onerror=alert(1)>';

// A bulk_dry_run result: addTag c over links tagged a.
function filterPlan(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    planId: PLAN_ID,
    digest: DIGEST,
    expiresAt: EXPIRES,
    operation: { kind: 'addTag', tag: 'c' },
    filter: { tag: 'a' },
    matched: 4,
    unchanged: 1,
    changes: [
      {
        linkId: L1,
        shortUrl: 'https://aconn.me/one',
        field: 'tags',
        before: ['a', 'b'],
        after: ['a', 'b', 'c'],
      },
      { linkId: L2, shortUrl: 'https://aconn.me/two', field: 'tags', before: [], after: ['c'] },
    ],
    errors: [
      {
        linkId: L3,
        shortUrl: 'https://aconn.me/three',
        code: 'too_many_tags',
        message: 'A link has at most 20 tags.',
      },
    ],
    ...over,
  };
}

// A csv_dry_run result: two changed links, a named and a random-slug
// create, and three refused rows.
function csvPlan(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    planId: PLAN_ID,
    digest: DIGEST,
    expiresAt: EXPIRES,
    operation: { kind: 'csv' },
    rows: 8,
    unchanged: 1,
    changes: [
      {
        row: 2,
        linkId: L1,
        shortUrl: 'https://aconn.me/one',
        field: 'title',
        before: 'Old',
        after: 'New',
      },
      {
        row: 2,
        linkId: L1,
        shortUrl: 'https://aconn.me/one',
        field: 'utm_source',
        before: null,
        after: 'news',
      },
      {
        row: 4,
        linkId: L2,
        shortUrl: 'https://aconn.me/two',
        field: 'slug',
        before: 'two',
        after: 'Two',
      },
    ],
    creates: [
      {
        row: 5,
        shortUrl: 'https://aconn.me/New-1',
        fields: [
          { field: 'domain', value: 'aconn.me' },
          { field: 'slug', value: 'New-1' },
          { field: 'destination', value: 'https://www.example.com/new' },
        ],
      },
      {
        row: 6,
        shortUrl: null,
        fields: [
          { field: 'domain', value: 'aconn.me' },
          { field: 'destination', value: 'https://www.example.com/random' },
        ],
      },
    ],
    errors: [
      {
        row: 3,
        linkId: L3,
        column: 'expires_at',
        code: 'invalid_value',
        message: 'expires_at: must be an ISO 8601 date-time with an offset',
      },
      {
        row: 7,
        linkId: L3,
        column: 'updated_at',
        code: 'stale',
        message: 'The link changed after the export. Export it again.',
      },
      {
        row: 8,
        linkId: null,
        column: null,
        code: 'slug_taken',
        message: 'dup is already a link on aconn.me.',
      },
    ],
    ...over,
  };
}

// A bulk_confirm result of the CSV plan.
function confirmResult(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    planId: PLAN_ID,
    applied: [
      { linkId: L1, shortUrl: 'https://aconn.me/one', row: 2 },
      { linkId: 'n1', shortUrl: 'https://aconn.me/New-1', row: 5 },
    ],
    refused: [
      {
        linkId: L2,
        shortUrl: 'https://aconn.me/two',
        row: 4,
        code: 'changed',
        message: 'The link changed after the dry run.',
      },
      {
        linkId: null,
        shortUrl: null,
        row: 6,
        code: 'slug_taken',
        message: 'Xy12abc is already a link on aconn.me.',
      },
      {
        linkId: L3,
        shortUrl: 'https://aconn.me/three',
        row: 7,
        code: 'gone',
        message: 'The link was deleted after the dry run.',
      },
    ],
    ...over,
  };
}

function ok(data: Record<string, unknown>): ToolOutcome {
  return { ok: true, data };
}

function failed(code: string, message: string): ToolOutcome {
  return { ok: false, code, message };
}

const app = (): HTMLElement => document.getElementById('app') as HTMLElement;
const text = (): string => (app().textContent ?? '').replace(/\s+/g, ' ');

function confirmButton(): HTMLButtonElement | null {
  return app().querySelector<HTMLButtonElement>('button[data-action="confirm"]');
}

// Mounts the view and delivers one tool result.
async function shown(outcome: ToolOutcome = ok(csvPlan())): Promise<{
  bridge: FakeBridge;
  view: { state(): State };
}> {
  const bridge = fakeBridge();
  const view = mountView(document, bridge, bulkDiffView);
  await flush();
  bridge.emitResult(outcome);
  await flush();
  return { bridge, view };
}

beforeEach(() => {
  document.body.innerHTML = '<main id="app"></main>';
});

describe('parsePlan', () => {
  it('normalizes a filter plan, joining tag arrays', () => {
    expect(parsePlan(filterPlan())).toEqual({
      planId: PLAN_ID,
      digest: DIGEST,
      expiresAt: EXPIRES,
      kind: 'filter',
      changes: [
        {
          row: null,
          linkId: L1,
          shortUrl: 'https://aconn.me/one',
          field: 'tags',
          before: 'a, b',
          after: 'a, b, c',
        },
        {
          row: null,
          linkId: L2,
          shortUrl: 'https://aconn.me/two',
          field: 'tags',
          before: '',
          after: 'c',
        },
      ],
      creates: [],
      errors: [
        {
          row: null,
          shortUrl: 'https://aconn.me/three',
          column: null,
          code: 'too_many_tags',
          message: 'A link has at most 20 tags.',
        },
      ],
      unchanged: 1,
    });
  });

  it.each([
    ['removeTag', { kind: 'removeTag', tag: 'a' }],
    ['moveDomain', { kind: 'moveDomain', domain: 'links.example.com' }],
    ['setExpiry', { kind: 'setExpiry', expiresAt: null }],
  ])('accepts a %s plan with string and null values', (_name, operation) => {
    const plan = parsePlan(
      filterPlan({
        operation,
        changes: [
          {
            linkId: L1,
            shortUrl: 'https://aconn.me/one',
            field: 'expiresAt',
            before: null,
            after: '2027-01-01T00:00:00.000Z',
          },
        ],
        errors: [],
      }),
    );
    expect(plan?.kind).toBe('filter');
    expect(plan?.changes[0]).toMatchObject({ before: null, after: '2027-01-01T00:00:00.000Z' });
  });

  it('normalizes a CSV plan with rows, columns and creates', () => {
    const plan = parsePlan(csvPlan());
    expect(plan?.kind).toBe('csv');
    expect(plan?.changes[1]).toEqual({
      row: 2,
      linkId: L1,
      shortUrl: 'https://aconn.me/one',
      field: 'utm_source',
      before: null,
      after: 'news',
    });
    expect(plan?.creates).toEqual([
      {
        row: 5,
        shortUrl: 'https://aconn.me/New-1',
        fields: [
          { field: 'domain', value: 'aconn.me' },
          { field: 'slug', value: 'New-1' },
          { field: 'destination', value: 'https://www.example.com/new' },
        ],
      },
      {
        row: 6,
        shortUrl: null,
        fields: [
          { field: 'domain', value: 'aconn.me' },
          { field: 'destination', value: 'https://www.example.com/random' },
        ],
      },
    ]);
    expect(plan?.errors[2]).toEqual({
      row: 8,
      shortUrl: null,
      column: null,
      code: 'slug_taken',
      message: 'dup is already a link on aconn.me.',
    });
    expect(plan?.unchanged).toBe(1);
  });

  const csvChange = (csvPlan().changes as Record<string, unknown>[])[0] as Record<string, unknown>;
  const csvCreate = (csvPlan().creates as Record<string, unknown>[])[0] as Record<string, unknown>;
  const csvError = (csvPlan().errors as Record<string, unknown>[])[0] as Record<string, unknown>;
  const filterChange = (filterPlan().changes as Record<string, unknown>[])[0] as Record<
    string,
    unknown
  >;
  const filterError = (filterPlan().errors as Record<string, unknown>[])[0] as Record<
    string,
    unknown
  >;

  it.each([
    ['no planId', filterPlan({ planId: 1 })],
    ['no digest', filterPlan({ digest: undefined })],
    ['no expiresAt', filterPlan({ expiresAt: null })],
    ['no operation', filterPlan({ operation: 'addTag' })],
    ['an unknown operation', filterPlan({ operation: { kind: 'deleteAll' } })],
    ['no unchanged count', filterPlan({ unchanged: '1' })],
    ['changes not an array', filterPlan({ changes: {} })],
    ['errors not an array', filterPlan({ errors: null })],
    ['a change that is not an object', filterPlan({ changes: ['x'] })],
    ['a change without a linkId', filterPlan({ changes: [{ ...filterChange, linkId: 1 }] })],
    ['a change without a shortUrl', filterPlan({ changes: [{ ...filterChange, shortUrl: null }] })],
    ['a change without a field', filterPlan({ changes: [{ ...filterChange, field: 2 }] })],
    ['a numeric before', filterPlan({ changes: [{ ...filterChange, before: 3 }] })],
    ['a missing after', filterPlan({ changes: [{ ...filterChange, after: undefined }] })],
    ['a non-string tag', filterPlan({ changes: [{ ...filterChange, after: ['a', 1] }] })],
    ['an error that is not an object', filterPlan({ errors: [7] })],
    ['an error without a shortUrl', filterPlan({ errors: [{ ...filterError, shortUrl: 1 }] })],
    ['an error without a code', filterPlan({ errors: [{ ...filterError, code: null }] })],
    ['an error without a message', filterPlan({ errors: [{ ...filterError, message: 1 }] })],
    ['a CSV plan without creates', csvPlan({ creates: undefined })],
    ['a CSV change without a row', csvPlan({ changes: [{ ...csvChange, row: '2' }] })],
    ['a CSV change with an array value', csvPlan({ changes: [{ ...csvChange, after: ['a'] }] })],
    ['a create that is not an object', csvPlan({ creates: [null] })],
    ['a create without a row', csvPlan({ creates: [{ ...csvCreate, row: null }] })],
    ['a create with a numeric shortUrl', csvPlan({ creates: [{ ...csvCreate, shortUrl: 5 }] })],
    ['a create without fields', csvPlan({ creates: [{ ...csvCreate, fields: {} }] })],
    [
      'a create field that is not an object',
      csvPlan({ creates: [{ ...csvCreate, fields: ['domain'] }] }),
    ],
    [
      'a create field without a value',
      csvPlan({ creates: [{ ...csvCreate, fields: [{ field: 'domain', value: null }] }] }),
    ],
    [
      'a create field without a name',
      csvPlan({ creates: [{ ...csvCreate, fields: [{ value: 'x' }] }] }),
    ],
    ['a CSV error without a row', csvPlan({ errors: [{ ...csvError, row: undefined }] })],
    ['a CSV error with a numeric column', csvPlan({ errors: [{ ...csvError, column: 4 }] })],
  ])('refuses %s', (_name, data) => {
    expect(parsePlan(data)).toBeNull();
  });

  it('refuses a bulk_confirm result', () => {
    expect(parsePlan(confirmResult())).toBeNull();
  });
});

describe('parseResult', () => {
  it('normalizes a bulk_confirm result, row null when absent', () => {
    expect(
      parseResult({
        planId: PLAN_ID,
        applied: [{ linkId: L1, shortUrl: 'https://aconn.me/one' }],
        refused: [
          { linkId: null, shortUrl: null, row: 6, code: 'slug_taken', message: 'Taken.' },
        ],
      }),
    ).toEqual({
      planId: PLAN_ID,
      applied: [{ row: null, linkId: L1, shortUrl: 'https://aconn.me/one' }],
      refused: [{ row: 6, linkId: null, shortUrl: null, code: 'slug_taken', message: 'Taken.' }],
    });
  });

  const applied = (confirmResult().applied as Record<string, unknown>[])[0] as Record<
    string,
    unknown
  >;
  const refused = (confirmResult().refused as Record<string, unknown>[])[0] as Record<
    string,
    unknown
  >;

  it.each([
    ['no planId', confirmResult({ planId: undefined })],
    ['applied not an array', confirmResult({ applied: 'x' })],
    ['refused not an array', confirmResult({ refused: undefined })],
    ['an applied row that is not an object', confirmResult({ applied: [1] })],
    ['an applied row without a linkId', confirmResult({ applied: [{ ...applied, linkId: null }] })],
    ['an applied row without a shortUrl', confirmResult({ applied: [{ ...applied, shortUrl: 1 }] })],
    ['an applied row with a string row', confirmResult({ applied: [{ ...applied, row: '2' }] })],
    ['a refused row that is not an object', confirmResult({ refused: ['x'] })],
    ['a refused row with a numeric linkId', confirmResult({ refused: [{ ...refused, linkId: 1 }] })],
    ['a refused row without a shortUrl', confirmResult({ refused: [{ ...refused, shortUrl: 1 }] })],
    ['a refused row with a string row', confirmResult({ refused: [{ ...refused, row: 'x' }] })],
    ['a refused row without a code', confirmResult({ refused: [{ ...refused, code: 1 }] })],
    ['a refused row without a message', confirmResult({ refused: [{ ...refused, message: 1 }] })],
  ])('refuses %s', (_name, data) => {
    expect(parseResult(data)).toBeNull();
  });
});

describe('confirmCount', () => {
  it('counts the changed links and the new links: the items a confirm applies', () => {
    expect(confirmCount(parsePlan(csvPlan())!)).toBe(4);
    expect(confirmCount(parsePlan(filterPlan())!)).toBe(2);
    expect(confirmCount(parsePlan(filterPlan({ changes: [] }))!)).toBe(0);
  });
});

describe('withToolResult and withConfirmOutcome', () => {
  it('ignores a host result while a confirm is in flight', () => {
    const confirming: State = {
      ...initialState,
      status: 'confirming',
      plan: parsePlan(csvPlan()),
    };
    expect(withToolResult(confirming, ok(filterPlan()))).toBe(confirming);
  });

  it('keeps the plan when a confirm answers with an unexpected result', () => {
    const plan = parsePlan(csvPlan());
    const next = withConfirmOutcome({ ...initialState, status: 'confirming', plan }, ok({}));
    expect(next).toEqual({
      status: 'error',
      plan,
      result: null,
      error: UNEXPECTED,
      triedPlanId: null,
    });
  });
});

describe('bulk diff view', () => {
  it('waits for the dry run', () => {
    mountView(document, fakeBridge(), bulkDiffView);
    expect(app().querySelector('.muted')?.textContent).toBe('Waiting for the dry run.');
  });

  it('renders a plan and calls no tool', async () => {
    const { bridge } = await shown(ok(filterPlan()));
    expect(bridge.callTool).not.toHaveBeenCalled();
    expect(text()).toContain('2 changes on 2 links, 0 new links, 1 error, 1 unchanged.');
  });

  it('renders a filter plan with tag arrays as before → after', async () => {
    await shown(ok(filterPlan()));
    const groups = [...app().querySelectorAll('tbody.link')];
    expect(groups.map((g) => g.querySelector('th')?.textContent?.trim())).toEqual([
      'https://aconn.me/one',
      'https://aconn.me/two',
    ]);
    const first = groups[0] as Element;
    expect(first.querySelector('.diff-before')?.textContent).toBe('a, b');
    expect(first.querySelector('.diff-after')?.textContent).toBe('a, b, c');
    expect(first.textContent?.replace(/\s+/g, ' ')).toContain('tags: a, b → a, b, c');
    // an empty tag list shows as empty, not as nothing
    expect(groups[1]?.querySelector('.diff-before')?.textContent).toBe('(empty)');
    const errors = app().querySelector('table.errors') as HTMLTableElement;
    expect([...errors.querySelectorAll('th')].map((th) => th.textContent)).toEqual([
      'Short URL',
      'Refused',
    ]);
    expect([...errors.querySelectorAll('tbody td')].map((td) => td.textContent?.trim())).toEqual([
      'https://aconn.me/three',
      'A link has at most 20 tags. (too_many_tags)',
    ]);
    expect(app().querySelector('table.creates')).toBeNull();
    expect(confirmButton()?.textContent).toBe('Apply to 2 links');
  });

  it('renders a CSV plan with row numbers, a random-slug create and errors with columns', async () => {
    await shown();
    const headings = [...app().querySelectorAll('tbody.link th')].map((th) =>
      th.textContent?.replace(/\s+/g, ' ').trim(),
    );
    expect(headings).toEqual(['Row 2: https://aconn.me/one', 'Row 4: https://aconn.me/two']);
    const lines = [...app().querySelectorAll('tbody.link td')].map((td) =>
      td.textContent?.replace(/\s+/g, ' ').trim(),
    );
    expect(lines).toEqual([
      'title: Old → New',
      'utm_source: (empty) → news',
      'slug: two → Two',
    ]);
    const creates = app().querySelector('table.creates') as HTMLTableElement;
    const createRows = [...creates.querySelectorAll('tbody tr')].map((tr) =>
      [...tr.querySelectorAll('td')].map((td) => td.textContent?.replace(/\s+/g, ' ').trim()),
    );
    expect(createRows).toEqual([
      [
        '5',
        'https://aconn.me/New-1',
        'domain: aconn.me slug: New-1 destination: https://www.example.com/new',
      ],
      ['6', 'random slug', 'domain: aconn.me destination: https://www.example.com/random'],
    ]);
    const errors = app().querySelector('table.errors') as HTMLTableElement;
    expect([...errors.querySelectorAll('th')].map((th) => th.textContent)).toEqual([
      'Row',
      'Column',
      'Refused',
    ]);
    const errorRows = [...errors.querySelectorAll('tbody tr')].map((tr) =>
      [...tr.querySelectorAll('td')].map((td) => td.textContent?.trim()),
    );
    expect(errorRows).toEqual([
      [
        '3',
        'expires_at',
        'expires_at: must be an ISO 8601 date-time with an offset (invalid_value)',
      ],
      ['7', 'updated_at', 'The link changed after the export. Export it again. (stale)'],
      ['8', '—', 'dup is already a link on aconn.me. (slug_taken)'],
    ]);
    expect(text()).toContain('3 changes on 2 links, 2 new links, 3 errors, 1 unchanged.');
    expect(text()).toContain(`Nothing has been written. The plan expires at ${EXPIRES}.`);
    // 2 changed links and 2 new links
    expect(confirmButton()?.textContent).toBe('Apply to 4 links');
    expect(confirmButton()?.getAttribute('type')).toBe('button');
  });

  it('says 1 link on a plan with one item', async () => {
    await shown(ok(filterPlan({ changes: [(filterPlan().changes as unknown[])[0]] })));
    expect(confirmButton()?.textContent).toBe('Apply to 1 link');
  });

  it('offers no Confirm on a plan with only errors', async () => {
    const { bridge } = await shown(ok(csvPlan({ changes: [], creates: [] })));
    expect(confirmButton()).toBeNull();
    expect(app().querySelector('button')).toBeNull();
    expect(text()).toContain('Nothing to confirm.');
    expect(text()).toContain('Nothing has been written.');
    expect(bridge.callTool).not.toHaveBeenCalled();
  });

  it('offers no Confirm on an empty plan', async () => {
    await shown(ok(filterPlan({ changes: [], errors: [], unchanged: 3 })));
    expect(confirmButton()).toBeNull();
    expect(text()).toContain('0 changes on 0 links, 0 new links, 0 errors, 3 unchanged.');
    expect(app().querySelector('table')).toBeNull();
  });

  it('confirms once with exactly planId and digest, with no button while it runs', async () => {
    const { bridge, view } = await shown();
    let answer: (outcome: ToolOutcome) => void = () => {};
    bridge.callTool.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const button = confirmButton() as HTMLButtonElement;
    button.click();
    button.click();
    await flush();
    expect(bridge.callTool).toHaveBeenCalledTimes(1);
    expect(bridge.callTool).toHaveBeenCalledWith(
      'bulk_confirm',
      { planId: PLAN_ID, digest: DIGEST },
      CONFIRM_TIMEOUT_MS,
    );
    expect(CONFIRM_TIMEOUT_MS).toBe(180000);
    expect(view.state().status).toBe('confirming');
    expect(confirmButton()).toBeNull();
    expect(text()).toContain('Applying…');
    expect(text()).not.toContain('Nothing has been written.');
    // a host result while confirming changes nothing
    bridge.emitResult(ok(filterPlan()));
    await flush();
    expect(view.state().status).toBe('confirming');
    answer(ok(confirmResult()));
    await flush();
    expect(bridge.callTool).toHaveBeenCalledTimes(1);
    expect(view.state().status).toBe('done');
  });

  it('shows the applied and refused rows of a confirm', async () => {
    const { bridge } = await shown();
    bridge.callTool.mockResolvedValue(ok(confirmResult()));
    confirmButton()?.click();
    await flush();
    expect(app().querySelector('h1')?.textContent).toBe('Bulk change confirmed');
    expect(text()).toContain('Applied 2, refused 3.');
    expect(confirmButton()).toBeNull();
    expect(text()).not.toContain('Nothing has been written.');
    const applied = app().querySelector('table.applied') as HTMLTableElement;
    expect(
      [...applied.querySelectorAll('tbody tr')].map((tr) =>
        [...tr.querySelectorAll('td')].map((td) => td.textContent?.trim()),
      ),
    ).toEqual([
      ['2', 'https://aconn.me/one'],
      ['5', 'https://aconn.me/New-1'],
    ]);
    const refused = app().querySelector('table.refused') as HTMLTableElement;
    expect(
      [...refused.querySelectorAll('tbody tr')].map((tr) =>
        [...tr.querySelectorAll('td')].map((td) => td.textContent?.trim()),
      ),
    ).toEqual([
      ['4', 'https://aconn.me/two', 'The link changed after the dry run. (changed)'],
      ['6', 'random slug', 'Xy12abc is already a link on aconn.me. (slug_taken)'],
      ['7', 'https://aconn.me/three', 'The link was deleted after the dry run. (gone)'],
    ]);
  });

  it('renders a bulk_confirm result opened alone as done, without rows for a filter plan', async () => {
    const { bridge, view } = await shown(
      ok({
        planId: PLAN_ID,
        applied: [{ linkId: L1, shortUrl: 'https://aconn.me/one' }],
        refused: [],
      }),
    );
    expect(view.state().status).toBe('done');
    expect(text()).toContain('Applied 1, refused 0.');
    expect(confirmButton()).toBeNull();
    expect(app().querySelector('table.refused')).toBeNull();
    const applied = app().querySelector('table.applied') as HTMLTableElement;
    expect([...applied.querySelectorAll('th')].map((th) => th.textContent)).toEqual(['Short URL']);
    expect(applied.querySelector('tbody td')?.textContent).toBe('https://aconn.me/one');
    expect(bridge.callTool).not.toHaveBeenCalled();
  });

  it('renders a confirm that applied nothing', async () => {
    await shown(ok({ planId: PLAN_ID, applied: [], refused: [] }));
    expect(text()).toContain('Applied 0, refused 0.');
    expect(app().querySelector('table')).toBeNull();
  });

  it.each([
    ['plan_expired', 'This plan expired. Run the dry run again.'],
    ['plan_applied', 'This plan was already confirmed.'],
    ['not_found', 'No such bulk plan.'],
    [
      'digest_mismatch',
      'The digest does not match this plan. Use the digest the dry run returned.',
    ],
  ])('shows %s with its message and no Confirm', async (code, message) => {
    const { bridge, view } = await shown();
    bridge.callTool.mockResolvedValue(failed(code, message));
    confirmButton()?.click();
    await flush();
    expect(view.state().status).toBe('error');
    expect(app().querySelector('.error')?.textContent).toBe(message);
    expect(confirmButton()).toBeNull();
    // the plan stays visible for reference
    expect(app().querySelector('tbody.link')).not.toBeNull();
    expect(text()).not.toContain('Nothing has been written.');
  });

  it('shows a row refused as a possible duplicate with its message', async () => {
    const message =
      'https://aconn.me/Xy12abc already has this destination and these UTM values. Remove the row, or give it a slug to create another link.';
    await shown(
      ok(
        csvPlan({
          errors: [{ row: 2, linkId: null, column: null, code: 'possible_duplicate', message }],
        }),
      ),
    );
    expect(text()).toContain(`${message} (possible_duplicate)`);
  });

  it('says a confirm that timed out may have applied changes, with no Confirm', async () => {
    const { bridge, view } = await shown();
    bridge.callTool.mockResolvedValue(failed('timeout', 'The host did not answer.'));
    confirmButton()?.click();
    await flush();
    expect(view.state().status).toBe('error');
    expect(app().querySelector('.error')?.textContent).toBe(
      'The confirm did not answer in time, and some changes may have been applied. Run the dry run again to check.',
    );
    expect(confirmButton()).toBeNull();
  });

  it.each([
    ['internal_error', 'Something went wrong.'],
    ['rpc_error', 'The host refused the call.'],
  ])('says changes may have been applied after %s, with no Confirm', async (code, message) => {
    const { bridge, view } = await shown();
    bridge.callTool.mockResolvedValue(failed(code, message));
    confirmButton()?.click();
    await flush();
    expect(view.state().status).toBe('error');
    expect(app().querySelector('.error')?.textContent).toBe(
      'The confirm failed, and some changes may have been applied. Run the dry run again to check.',
    );
    expect(confirmButton()).toBeNull();
    expect(text()).not.toContain('Nothing has been written.');
    expect(bridge.callTool).toHaveBeenCalledTimes(1);
  });

  it('restores the Confirm button after a refused request, without saying nothing was written', async () => {
    const { bridge, view } = await shown();
    bridge.callTool.mockResolvedValueOnce(failed('tool_error', 'Input validation error: bad id'));
    confirmButton()?.click();
    await flush();
    expect(view.state().status).toBe('plan');
    expect(app().querySelector('.error')?.textContent).toBe('Input validation error: bad id');
    expect(confirmButton()?.textContent).toBe('Apply to 4 links');
    expect(text()).not.toContain('Nothing has been written.');
    expect(text()).toContain(`The plan expires at ${EXPIRES}.`);
    bridge.callTool.mockResolvedValueOnce(ok(confirmResult()));
    confirmButton()?.click();
    await flush();
    expect(bridge.callTool).toHaveBeenCalledTimes(2);
    expect(view.state().status).toBe('done');
    expect(app().querySelector('.error')).toBeNull();
  });

  it('ignores the confirmed plan delivered again after done', async () => {
    const { bridge, view } = await shown();
    bridge.callTool.mockResolvedValue(ok(confirmResult()));
    confirmButton()?.click();
    await flush();
    bridge.emitResult(ok(csvPlan()));
    await flush();
    expect(view.state().status).toBe('done');
    expect(confirmButton()).toBeNull();
  });

  it('ignores the plan delivered again after a final error', async () => {
    const { bridge, view } = await shown();
    bridge.callTool.mockResolvedValue(failed('timeout', 'The host did not answer.'));
    confirmButton()?.click();
    await flush();
    bridge.emitResult(ok(csvPlan()));
    await flush();
    expect(view.state().status).toBe('error');
    expect(confirmButton()).toBeNull();
    expect(text()).not.toContain('Nothing has been written.');
  });

  it('ignores a plan whose confirm result was opened on its own', async () => {
    const { bridge, view } = await shown(ok(confirmResult()));
    bridge.emitResult(ok(csvPlan()));
    await flush();
    expect(view.state().status).toBe('done');
    expect(confirmButton()).toBeNull();
    // another plan still shows
    bridge.emitResult(ok(csvPlan({ planId: 'other' })));
    await flush();
    expect(confirmButton()?.textContent).toBe('Apply to 4 links');
    expect(text()).toContain('Nothing has been written.');
  });

  it('calls no tool on tool input or a host context change', async () => {
    const { bridge, view } = await shown();
    bridge.emitInput({ csv: 'id,title' });
    bridge.emitContext({ theme: 'dark', variables: { '--color-text-primary': '#fff' } });
    await flush();
    expect(bridge.callTool).not.toHaveBeenCalled();
    expect(view.state().status).toBe('plan');
    expect(confirmButton()).not.toBeNull();
  });

  it('runs nothing on a confirm action without a plan to confirm', async () => {
    const bridge = fakeBridge();
    const view = mountView(document, bridge, bulkDiffView);
    await flush();
    // a forged button: the view never renders one in these states
    app().innerHTML = '<button type="button" data-action="confirm">x</button>';
    confirmButton()?.click();
    await flush();
    expect(bridge.callTool).not.toHaveBeenCalled();
    bridge.emitResult(ok(csvPlan({ changes: [], creates: [] })));
    await flush();
    app().innerHTML = '<button type="button" data-action="confirm">x</button>';
    confirmButton()?.click();
    await flush();
    expect(bridge.callTool).not.toHaveBeenCalled();
    expect(view.state().status).toBe('plan');
  });

  it('shows the tool error of a failed dry run', async () => {
    const { view } = await shown(failed('too_many_changes', 'A plan covers at most 100 links.'));
    expect(view.state().status).toBe('error');
    expect(app().querySelector('.error')?.textContent).toBe('A plan covers at most 100 links.');
    expect(confirmButton()).toBeNull();
  });

  it('shows an unexpected result for data that is neither a plan nor a result', async () => {
    await shown(ok({ planId: PLAN_ID }));
    expect(app().querySelector('.error')?.textContent).toBe(UNEXPECTED);
    expect(confirmButton()).toBeNull();
  });

  it('replaces a shown plan with a new one', async () => {
    const { bridge, view } = await shown();
    bridge.emitResult(ok(filterPlan({ planId: 'other' })));
    await flush();
    expect(view.state().plan?.planId).toBe('other');
    expect(confirmButton()?.textContent).toBe('Apply to 2 links');
  });

  it('renders hostile short URLs, values, fields and messages as text', async () => {
    await shown(
      ok(
        csvPlan({
          changes: [
            {
              row: 2,
              linkId: L1,
              shortUrl: HOSTILE,
              field: `"><b>f</b>`,
              before: `"'&<script>`,
              after: HOSTILE,
            },
          ],
          creates: [
            { row: 3, shortUrl: HOSTILE, fields: [{ field: '<i>x</i>', value: HOSTILE }] },
          ],
          errors: [
            { row: 4, linkId: null, column: '<u>c</u>', code: '<s>x</s>', message: HOSTILE },
          ],
        }),
      ),
    );
    expect(app().querySelector('img, script, b, i, u, s')).toBeNull();
    expect(text()).toContain(HOSTILE);
    expect(text()).toContain(`"'&<script>`);
    expect(text()).toContain('<i>x</i>');
    expect(app().querySelector('[href], [src]')).toBeNull();
  });

  it('renders hostile text in a confirm result as text', async () => {
    await shown(
      ok({
        planId: PLAN_ID,
        applied: [{ linkId: L1, shortUrl: HOSTILE }],
        refused: [{ linkId: L2, shortUrl: HOSTILE, code: '<b>c</b>', message: HOSTILE }],
      }),
    );
    expect(app().querySelector('img, b')).toBeNull();
    expect(text()).toContain(HOSTILE);
    expect(text()).toContain(`${HOSTILE} (<b>c</b>)`);
  });

  it('renders hostile text in a filter plan as text', async () => {
    await shown(
      ok(
        filterPlan({
          changes: [
            { linkId: L1, shortUrl: HOSTILE, field: 'tags', before: [HOSTILE], after: ['<b>t</b>'] },
          ],
          errors: [{ linkId: L3, shortUrl: `"><img src=y>`, code: '<b>c</b>', message: HOSTILE }],
        }),
      ),
    );
    expect(app().querySelector('img, b')).toBeNull();
    expect(app().querySelector('tbody.link th')?.textContent?.trim()).toBe(HOSTILE);
    const errors = [...app().querySelectorAll('table.errors tbody td')].map((td) =>
      td.textContent?.trim(),
    );
    expect(errors).toEqual([`"><img src=y>`, `${HOSTILE} (<b>c</b>)`]);
  });

  it('gives every action button type="button"', async () => {
    await shown();
    const buttons = [...app().querySelectorAll('button[data-action]')];
    expect(buttons.length).toBeGreaterThan(0);
    for (const button of buttons) expect(button.getAttribute('type')).toBe('button');
  });
});
