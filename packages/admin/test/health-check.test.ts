import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  checkLinkHealth,
  HEALTH_BATCH_SIZE,
  HEALTH_CONCURRENCY,
  HEALTH_RECHECK_MS,
} from '../src/links/health';
import {
  callApi,
  callApiText,
  createDomainViaApi,
  createLinkViaApi,
  newAccount,
  seedLinks,
} from './helpers/api';
import { setHealth } from './helpers/clicks';
import { captureLogs, mockFetch } from './helpers/fetch-mock';

const NOW = new Date('2026-12-14T03:15:00.000Z');
const NOW_ISO = '2026-12-14T03:15:00.000Z';

const ok = () => new Response('', { status: 200 });
const notFound = () => new Response('', { status: 404 });

// The tests share D1 within this file and the check scans every
// account, so each test starts with every existing link just checked:
// only the links a test makes are due.
beforeEach(async () => {
  await env.DB.prepare('UPDATE link SET health_checked_at = ?').bind(NOW_ISO).run();
});

afterEach(() => vi.restoreAllMocks());

async function setup() {
  const { token, accountId } = await newAccount();
  const host = await createDomainViaApi(token);
  const link = (destination: string) =>
    createLinkViaApi(token, { domain: host, destination, openGraph: 'skip' });
  return { token, accountId, host, link };
}

interface HealthRow {
  health_status: string | null;
  health_http_status: number | null;
  health_checked_at: string | null;
  destination: string;
  updated_at: string;
}

async function row(id: string): Promise<HealthRow> {
  return (await env.DB.prepare(
    `SELECT health_status, health_http_status, health_checked_at, destination, updated_at
       FROM link WHERE id = ?`,
  )
    .bind(id)
    .first<HealthRow>())!;
}

describe('constants', () => {
  it('batches 100, rechecks after 20 hours, probes 6 at a time', () => {
    expect(HEALTH_BATCH_SIZE).toBe(100);
    expect(HEALTH_RECHECK_MS).toBe(20 * 60 * 60 * 1000);
    expect(HEALTH_CONCURRENCY).toBe(6);
  });
});

describe('checkLinkHealth', () => {
  it('records each result and reports problems', async () => {
    const { token, host, link } = await setup();
    const good = await link('https://ok.example.com/');
    const gone = await link('https://gone.example.com/');
    mockFetch({
      'GET https://ok.example.com/': ok,
      'GET https://gone.example.com/': notFound,
    });
    expect(await checkLinkHealth(env, NOW)).toEqual({ checked: 2, problems: 1, written: 2 });
    expect(await row(good.id)).toMatchObject({
      health_status: 'ok',
      health_http_status: 200,
      health_checked_at: NOW_ISO,
    });
    expect(await row(gone.id)).toMatchObject({
      health_status: 'not_found',
      health_http_status: 404,
      health_checked_at: NOW_ISO,
    });
    const report = await callApi(token, 'GET', `/reports/health?domain=${host}`);
    expect(report.body.problems.map((p: { id: string }) => p.id)).toEqual([gone.id]);
  });

  it('does nothing when no link is due', async () => {
    const logs = captureLogs();
    const net = mockFetch({});
    expect(await checkLinkHealth(env, NOW)).toEqual({ checked: 0, problems: 0, written: 0 });
    expect(net.calls).toHaveLength(0);
    expect(logs.text()).toContain('slingshot: health check done');
  });

  it('rechecks a link checked 20 hours or more ago, not a newer one', async () => {
    const { link } = await setup();
    const due = await link('https://due.example.com/');
    const fresh = await link('https://fresh.example.com/');
    await setHealth(due.id, 'ok', 200, '2026-12-13T07:00:00.000Z');
    await setHealth(fresh.id, 'ok', 200, '2026-12-13T08:00:00.000Z');
    const net = mockFetch({ 'GET https://due.example.com/': notFound });
    expect(await checkLinkHealth(env, NOW)).toEqual({ checked: 1, problems: 1, written: 1 });
    expect(net.calls.map((c) => new URL(c.url).host)).toEqual(['due.example.com']);
    expect((await row(due.id)).health_status).toBe('not_found');
    expect((await row(fresh.id)).health_checked_at).toBe('2026-12-13T08:00:00.000Z');
  });

  it('skips an expired link and checks a scheduled one', async () => {
    const { link } = await setup();
    const expired = await link('https://expired.example.com/');
    const scheduled = await link('https://scheduled.example.com/');
    await env.DB.prepare('UPDATE link SET expires_at = ? WHERE id = ?')
      .bind('2026-12-14T03:00:00.000Z', expired.id)
      .run();
    await env.DB.prepare('UPDATE link SET starts_at = ? WHERE id = ?')
      .bind('2026-12-15T00:00:00.000Z', scheduled.id)
      .run();
    const net = mockFetch({ 'GET https://scheduled.example.com/': ok });
    expect(await checkLinkHealth(env, NOW)).toEqual({ checked: 1, problems: 0, written: 1 });
    expect(net.calls).toHaveLength(1);
    expect((await row(expired.id)).health_checked_at).toBeNull();
  });

  it('checks 100 of 101 due links, then the last one', async () => {
    const { accountId, host, link } = await setup();
    await link('https://seed-anchor.example.com/');
    const ids = await seedLinks(accountId, host, 100);
    // the anchor link plus 100 seeded: 101 due
    const net = mockFetch({
      'GET https://www.example.com/': ok,
      'GET https://seed-anchor.example.com/': ok,
    });
    const first = await checkLinkHealth(env, NOW);
    expect(first).toEqual({ checked: 100, problems: 0, written: 100 });
    expect(net.calls).toHaveLength(100);
    const second = await checkLinkHealth(env, NOW);
    expect(second).toEqual({ checked: 1, problems: 0, written: 1 });
    expect(net.calls).toHaveLength(101);
    const left = await env.DB.prepare(
      `SELECT count(*) AS n FROM link WHERE health_checked_at IS NULL AND id IN (${ids
        .map(() => '?')
        .join(',')})`,
    )
      .bind(...ids)
      .first<{ n: number }>();
    expect(left!.n).toBe(0);
  });

  it('honors a smaller batch size', async () => {
    const { link } = await setup();
    await link('https://a.example.com/');
    await link('https://b.example.com/');
    const net = mockFetch({ 'GET https://a.example.com/': ok, 'GET https://b.example.com/': ok });
    expect(await checkLinkHealth(env, NOW, { batchSize: 1 })).toEqual({
      checked: 1,
      problems: 0,
      written: 1,
    });
    expect(net.calls).toHaveLength(1);
  });

  it('probes exactly 6 at a time', async () => {
    const { link } = await setup();
    const total = 20;
    for (let i = 0; i < total; i++) {
      await link(`https://pool.example.com/p${i}`);
    }
    let inflight = 0;
    let peak = 0;
    let started = 0;
    let waiting: Array<() => void> = [];
    const gated = async () => {
      inflight++;
      started++;
      peak = Math.max(peak, inflight);
      if (inflight >= HEALTH_CONCURRENCY || started === total) {
        const release = waiting;
        waiting = [];
        release.forEach((go) => go());
      } else {
        await new Promise<void>((go) => waiting.push(go));
      }
      inflight--;
      return ok();
    };
    mockFetch(
      Object.fromEntries(
        Array.from({ length: total }, (_, i) => [`GET https://pool.example.com/p${i}`, gated]),
      ),
    );
    expect(await checkLinkHealth(env, NOW)).toEqual({ checked: total, problems: 0, written: total });
    expect(peak).toBe(HEALTH_CONCURRENCY);
  });

  it('skips a link whose destination changed or that was deleted during the run', async () => {
    const { link } = await setup();
    const moved = await link('https://old.example.com/');
    const deleted = await link('https://doomed.example.com/');
    const kept = await link('https://kept.example.com/');
    mockFetch({
      'GET https://old.example.com/': async () => {
        await env.DB.prepare('UPDATE link SET destination = ? WHERE id = ?')
          .bind('https://new.example.com/', moved.id)
          .run();
        return ok();
      },
      'GET https://doomed.example.com/': async () => {
        await env.DB.prepare('DELETE FROM link WHERE id = ?').bind(deleted.id).run();
        return notFound();
      },
      'GET https://kept.example.com/': ok,
    });
    expect(await checkLinkHealth(env, NOW)).toEqual({ checked: 3, problems: 1, written: 1 });
    expect(await row(moved.id)).toMatchObject({
      destination: 'https://new.example.com/',
      health_status: null,
      health_checked_at: null,
    });
    expect((await row(kept.id)).health_status).toBe('ok');
    expect(
      await env.DB.prepare('SELECT 1 FROM link WHERE id = ?').bind(deleted.id).first(),
    ).toBeNull();
  });

  it('leaves updated_at, change_log and a CSV export untouched', async () => {
    const { token, link } = await setup();
    const made = await link('https://ok.example.com/');
    const before = await row(made.id);
    const logCount = () =>
      env.DB.prepare('SELECT count(*) AS n FROM change_log WHERE link_id = ?')
        .bind(made.id)
        .first<{ n: number }>();
    const logged = (await logCount())!.n;
    const exported = (await callApiText(token, '/bulk/export')).text;
    mockFetch({ 'GET https://ok.example.com/': ok });
    await checkLinkHealth(env, NOW);
    expect((await row(made.id)).updated_at).toBe(before.updated_at);
    expect((await logCount())!.n).toBe(logged);
    const dry = await callApi(token, 'POST', '/bulk/csv/dry-run', { csv: exported });
    expect(dry.status).toBe(200);
    expect(dry.body.errors).toEqual([]);
    expect(dry.body.changes).toEqual([]);
    expect(dry.body.unchanged).toBe(1);
  });

  it('logs the counts and no destination', async () => {
    const { link } = await setup();
    await link('https://secret-host.example.com/private?token=abc');
    const logs = captureLogs();
    mockFetch({ 'GET https://secret-host.example.com/private': notFound });
    await checkLinkHealth(env, NOW);
    expect(logs.text()).toContain('slingshot: health check done');
    expect(logs.text()).toContain('"checked":1');
    expect(logs.text()).toContain('"problems":1');
    expect(logs.text()).not.toContain('secret-host');
    expect(logs.text()).not.toContain('abc');
  });
});
