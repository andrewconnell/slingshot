import { agentRecords } from '@andrewconnell/slingshot-core/discovery';
import { describe, expect, it } from 'vitest';
import {
  checkAgentRecord,
  DOH_URL,
  normalizeSvcb,
  parseSvcb,
  resolveDoh,
  sameAgentRecord,
  txtText,
  type DohResult,
} from '../src/discovery/dns.ts';
import { testDeps } from './helpers/deps.ts';
import { fakeFetch, jsonReply } from './helpers/fetch.ts';

const HEX =
  '\\# 37 00 01 05 6c 69 6e 6b 73 07 65 78 61 6d 70 6c 65 03 63 6f 6d 00 00 01 00 06 02 68 32 02 68 33 00 03 00 02 01 bb';
const NORMAL = '1 links.example.com alpn=h2,h3 port=443';
const rec = agentRecords('aconn.me', 'links.example.com');

describe('parseSvcb', () => {
  it.each([
    '1 links.example.com. alpn="h2,h3" port=443',
    '1 Links.Example.com alpn=h3,h2 port="443"',
    HEX,
    `\\# 37 ${HEX.slice(6).replace(/ /g, '')}`,
  ])('normalizes %s', (input) => {
    expect(normalizeSvcb(parseSvcb(input)!)).toBe(NORMAL);
  });

  it('parses the root target and keeps unknown keys', () => {
    expect(parseSvcb('0 .')).toEqual({ priority: 0, target: '.', params: {} });
    expect(parseSvcb('1 a.example. key65000=ab')?.params).toEqual({ key65000: 'ab' });
    expect(parseSvcb('1 a.example. no-default-alpn')?.params).toEqual({
      'no-default-alpn': '',
    });
    expect(normalizeSvcb(parseSvcb('0 .')!)).toBe('0 .');
  });

  it('keeps an unknown wire key as lowercase hex', () => {
    expect(parseSvcb('\\# 9 00 01 00 00 05 00 02 AB cd')?.params).toEqual({ key5: 'abcd' });
  });

  it('parses wire forms of the root target and unknown keys', () => {
    expect(parseSvcb('\\# 7 00 01 00 00 05 00 00')).toEqual({
      priority: 1,
      target: '.',
      params: { key5: '' },
    });
  });

  it.each([
    '',
    'x a.example.',
    '70000 a.example.',
    '1 a.example. port=1 port=2',
    '1',
    HEX.replace('37', '36'),
    '\\# 3 00 01',
    '\\# 2 zz zz',
    '\\# x',
    '\\# 0',
    '\\# 2 00 01',
    '\\# 5 00 01 05 6c 69',
    '\\# 1 00',
    '\\# 8 00 01 00 00 05 00 05 00',
    // a 1-byte port, declared length matching
    HEX.replace('37', '36').replace('00 03 00 02 01 bb', '00 03 00 01 bb'),
    // an alpn id longer than its value
    '\\# 13 00 01 00 00 01 00 06 07 68 32 02 68 33',
    // a duplicate key on the wire
    '\\# 11 00 01 00 00 05 00 00 00 05 00 00',
    // a header that runs past the end
    '\\# 6 00 01 00 00 03 00',
    // odd hex digits
    '\\# 2 000',
  ])('rejects %j', (input) => {
    expect(parseSvcb(input)).toBeNull();
  });
});

describe('txtText', () => {
  it('joins the quoted strings', () => {
    expect(txtText('"url=https://a.example/x"')).toBe('url=https://a.example/x');
    expect(txtText('"a" "b"')).toBe('ab');
    expect(txtText('"a\\"b"')).toBe('a"b');
    expect(txtText('plain')).toBe('plain');
  });
});

describe('sameAgentRecord', () => {
  it('compares SVCB and TXT content, and the type', () => {
    expect(sameAgentRecord('SVCB', '1 links.example.com. alpn="h2,h3" port="443"', rec[0]!)).toBe(true);
    expect(sameAgentRecord('SVCB', '1 www.example.com. alpn="h2,h3" port="443"', rec[0]!)).toBe(false);
    expect(sameAgentRecord('SVCB', 'garbage', rec[0]!)).toBe(false);
    expect(
      sameAgentRecord('TXT', '"url=https://aconn.me/.well-known/ai-catalog.json"', rec[2]!),
    ).toBe(true);
    expect(sameAgentRecord('TXT', '"url=other"', rec[2]!)).toBe(false);
    expect(sameAgentRecord('CNAME', 'x.example', rec[0]!)).toBe(false);
  });
});

describe('resolveDoh', () => {
  const url = `${DOH_URL}?name=_index._agents.aconn.me&type=SVCB&do=1`;

  it('asks Cloudflare and maps the answer', async () => {
    const { fetch, calls } = fakeFetch({
      [`GET ${url}`]: jsonReply(200, {
        Status: 0,
        AD: true,
        Answer: [{ type: 5, data: 'x.' }, { type: 64, data: HEX }, { type: 64 }],
      }),
    });
    expect(await resolveDoh(testDeps({ fetch }), '_index._agents.aconn.me', 'SVCB')).toEqual({
      status: 0,
      authenticated: true,
      answers: [
        { type: 5, data: 'x.' },
        { type: 64, data: HEX },
      ],
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.headers.get('accept')).toBe('application/dns-json');
  });

  it('maps an NXDOMAIN body without an Answer', async () => {
    const { fetch } = fakeFetch({ [`GET ${url}`]: jsonReply(200, { Status: 3, AD: true }) });
    expect(await resolveDoh(testDeps({ fetch }), '_index._agents.aconn.me', 'SVCB')).toEqual({
      status: 3,
      authenticated: true,
      answers: [],
    });
  });

  it('reports a failed lookup', async () => {
    const down = fakeFetch({ [`GET ${url}`]: jsonReply(500, {}) });
    const deps = testDeps({ fetch: down.fetch });
    expect(await resolveDoh(deps, '_index._agents.aconn.me', 'SVCB')).toEqual({
      error: 'lookup failed',
    });
    expect(down.calls).toHaveLength(3);
    expect(deps.sleeps).toHaveLength(2);

    const empty = fakeFetch({ [`GET ${url}`]: jsonReply(200, {}) });
    expect(
      await resolveDoh(testDeps({ fetch: empty.fetch }), '_index._agents.aconn.me', 'SVCB'),
    ).toEqual({ error: 'lookup failed' });

    const offline = testDeps({ fetch: () => Promise.reject(new Error('offline')) });
    expect(await resolveDoh(offline, '_index._agents.aconn.me', 'SVCB')).toEqual({
      error: 'lookup failed',
    });
  });
});

describe('checkAgentRecord', () => {
  const result = (over: Partial<Extract<DohResult, { status: number }>>): DohResult => ({
    status: 0,
    authenticated: true,
    answers: [],
    ...over,
  });
  const good = { type: 64, data: '1 links.example.com. alpn="h2,h3" port=443' };

  it('reports each failure', () => {
    expect(checkAgentRecord({ error: 'lookup failed' }, rec[0]!).detail).toBe('lookup failed');
    expect(checkAgentRecord(result({ status: 3 }), rec[0]!)).toEqual({
      ok: false,
      detail: 'not found (NXDOMAIN)',
    });
    expect(checkAgentRecord(result({ status: 2 }), rec[0]!).detail).toBe('DNS status 2');
    expect(checkAgentRecord(result({}), rec[0]!).detail).toBe('not found');
    expect(
      checkAgentRecord(result({ answers: [{ type: 16, data: '"x"' }] }), rec[0]!).detail,
    ).toBe('not found');
  });

  it('names the first answer of the record own type', () => {
    const answers = [
      { type: 5, data: 'x.' },
      { type: 64, data: '1 www.example.com. alpn=h2 port=443' },
    ];
    expect(checkAgentRecord(result({ answers }), rec[0]!)).toEqual({
      ok: false,
      detail:
        'found 1 www.example.com. alpn=h2 port=443, expected 1 links.example.com. alpn="h2,h3" port=443',
    });
  });

  it('requires DNSSEC validation', () => {
    expect(
      checkAgentRecord(result({ authenticated: false, answers: [good] }), rec[0]!),
    ).toEqual({ ok: false, detail: 'DNSSEC not validated' });
    const txt = { type: 16, data: '"url=https://aconn.me/.well-known/ai-catalog.json"' };
    expect(
      checkAgentRecord(result({ authenticated: false, answers: [txt] }), rec[2]!).detail,
    ).toBe('DNSSEC not validated');
  });

  it('accepts a validated match', () => {
    expect(checkAgentRecord(result({ answers: [good] }), rec[0]!)).toEqual({
      ok: true,
      detail: '1 links.example.com. alpn="h2,h3" port=443 (DNSSEC validated)',
    });
  });
});
