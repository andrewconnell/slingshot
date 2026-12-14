import { agentRecords } from '@andrewconnell/slingshot-core/discovery';
import { describe, expect, it } from 'vitest';
import {
  checkAgentRecord,
  DOH_URL,
  normalizeSvcb,
  parseSvcb,
  printable,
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

  it("names the first answer of the record's own type", () => {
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

describe('fix round 1', () => {
  const url = `${DOH_URL}?name=_index._agents.aconn.me&type=SVCB&do=1`;
  const resolveWith = (reply: Response) =>
    resolveDoh(
      testDeps({ fetch: fakeFetch({ [`GET ${url}`]: reply }).fetch }),
      '_index._agents.aconn.me',
      'SVCB',
    );
  const ok = (answers: Array<{ type: number; data: string }>): DohResult => ({
    status: 0,
    authenticated: true,
    answers,
  });

  it('is not authenticated without AD: true', async () => {
    expect(await resolveWith(jsonReply(200, { Status: 0, Answer: [] }))).toEqual({
      status: 0,
      authenticated: false,
      answers: [],
    });
    expect(await resolveWith(jsonReply(200, { Status: 0, AD: false }))).toEqual({
      status: 0,
      authenticated: false,
      answers: [],
    });
  });

  it('treats a 4xx answer with a Status body as a failed lookup', async () => {
    expect(await resolveWith(jsonReply(400, { Status: 0 }))).toEqual({
      error: 'lookup failed',
    });
  });

  it('judges the RFC 3597 form', () => {
    expect(sameAgentRecord('SVCB', HEX, rec[0]!)).toBe(true);
    expect(checkAgentRecord(ok([{ type: 64, data: HEX }]), rec[0]!)).toEqual({
      ok: true,
      detail: '1 links.example.com. alpn="h2,h3" port=443 (DNSSEC validated)',
    });
  });

  it('sorts keys when normalizing', () => {
    const a = parseSvcb('1 links.example.com. port=443 alpn=h2,h3')!;
    expect(normalizeSvcb(a)).toBe(NORMAL);
  });

  it('reads the high byte of wire numbers', () => {
    expect(parseSvcb('\\# 8 01 00 00 fd e8 00 01 ab')).toEqual({
      priority: 256,
      target: '.',
      params: { key65000: 'ab' },
    });
  });

  it('lowercases a wire target', () => {
    expect(parseSvcb('\\# 7 00 01 01 41 01 42 00')?.target).toBe('a.b');
  });

  it('bounds the priority', () => {
    expect(parseSvcb('65535 a.example.')?.priority).toBe(65535);
    expect(parseSvcb('65536 a.example.')).toBeNull();
  });

  it('matches a later answer of the record type', () => {
    const wrong = { type: 64, data: '1 www.example.com. alpn=h2 port=443' };
    const right = { type: 64, data: '1 links.example.com. alpn="h2,h3" port=443' };
    expect(checkAgentRecord(ok([wrong, right]), rec[0]!).ok).toBe(true);
  });

  it('checks TXT records through checkAgentRecord', () => {
    const txt = '"url=https://aconn.me/.well-known/ai-catalog.json"';
    expect(checkAgentRecord(ok([{ type: 16, data: txt }]), rec[2]!)).toEqual({
      ok: true,
      detail: 'url=https://aconn.me/.well-known/ai-catalog.json (DNSSEC validated)',
    });
    expect(checkAgentRecord(ok([{ type: 16, data: '"url=other"' }]), rec[2]!).detail).toBe(
      'found "url=other", expected url=https://aconn.me/.well-known/ai-catalog.json',
    );
  });

  it('strips C0, DEL and C1 control characters from the found text', () => {
    const data = '1 www.example.com.\u001b[31m\r\n\u0085 alpn=h2\u007f\u009b\u0080';
    expect(checkAgentRecord(ok([{ type: 64, data }]), rec[0]!).detail).toBe(
      'found 1 www.example.com.[31m alpn=h2, expected 1 links.example.com. alpn="h2,h3" port=443',
    );
  });
});

describe('printable', () => {
  it('removes C0, DEL and C1 controls and keeps other text', () => {
    expect(printable('a\u0000b\u001fc\u007fd\u0080e\u009bf\u009fg')).toBe('abcdefg');
    expect(printable('\u00a0é → ✓ \u2028')).toBe('\u00a0é → ✓ \u2028');
  });
});
