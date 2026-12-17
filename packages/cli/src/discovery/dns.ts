import {
  agentRecordValue,
  type AgentRecord,
} from '@andrewconnell/slingshot-core/discovery';
import type { Deps } from '../deps.ts';
import { fetchJson } from '../http.ts';
import { isObj } from '../json.ts';

export interface Svcb {
  priority: number;
  /** Lowercase, no trailing dot; `.` for the root. */
  target: string;
  /** Keyed by lowercase name. An unknown wire key N is `key<N>`. */
  params: Record<string, string>;
}

export const DOH_URL = 'https://cloudflare-dns.com/dns-query';

/**
 * Text from the network or Cloudflare, safe to print: C0 (U+0000 to
 * U+001F), DEL (U+007F) and C1 (U+0080 to U+009F) controls removed,
 * so a fetched value cannot move the cursor or recolor the terminal.
 */
export function printable(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f-\u009f]/g, '');
}

const SVCB_TYPE = 64;
const TXT_TYPE = 16;

// One place for the duplicate-key rule, used by both formats.
function addParam(params: Record<string, string>, key: string, value: string): boolean {
  if (Object.hasOwn(params, key)) return false;
  params[key] = value;
  return true;
}

function targetName(raw: string): string {
  const lower = raw.toLowerCase();
  return lower === '.' ? '.' : lower.replace(/\.$/, '');
}

function parsePresentation(data: string): Svcb | null {
  const tokens = data.match(/(?:[^\s"]|"[^"]*")+/g) ?? [];
  const [priorityText, target, ...rest] = tokens;
  if (priorityText === undefined || !/^\d+$/.test(priorityText)) return null;
  const priority = Number(priorityText);
  if (priority > 65535 || target === undefined) return null;
  const params: Record<string, string> = {};
  for (const token of rest) {
    const at = token.indexOf('=');
    const key = (at === -1 ? token : token.slice(0, at)).toLowerCase();
    let value = at === -1 ? '' : token.slice(at + 1);
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1);
    }
    if (!addParam(params, key, value)) return null;
  }
  return { priority, target: targetName(target), params };
}

function wireParam(key: number, value: number[]): string | null {
  if (key === 1) {
    const ids: string[] = [];
    let at = 0;
    while (at < value.length) {
      const length = value[at] as number;
      if (at + 1 + length > value.length) return null;
      ids.push(String.fromCharCode(...value.slice(at + 1, at + 1 + length)));
      at += 1 + length;
    }
    return ids.join(',');
  }
  if (key === 3) {
    return value.length === 2
      ? String(((value[0] as number) << 8) | (value[1] as number))
      : null;
  }
  return value.map((b) => b.toString(16).padStart(2, '0')).join('');
}

function parseWire(data: string): Svcb | null {
  const match = /^\\#\s+(\d+)((?:\s+\S+)*)\s*$/.exec(data);
  if (match === null) return null;
  const hex = (match[2] as string).replace(/\s+/g, '');
  if (!/^(?:[0-9a-fA-F]{2})*$/.test(hex)) return null;
  const bytes = Array.from({ length: hex.length / 2 }, (_, i) =>
    parseInt(hex.slice(2 * i, 2 * i + 2), 16),
  );
  if (bytes.length !== Number(match[1])) return null;

  const u16 = (at: number) => ((bytes[at] as number) << 8) | (bytes[at + 1] as number);
  if (bytes.length < 2) return null;
  const priority = u16(0);
  let at = 2;
  const labels: string[] = [];
  for (;;) {
    if (at >= bytes.length) return null;
    const length = bytes[at] as number;
    at += 1;
    if (length === 0) break;
    if (length > 63 || at + length > bytes.length) return null;
    labels.push(String.fromCharCode(...bytes.slice(at, at + length)));
    at += length;
  }
  const params: Record<string, string> = {};
  while (at < bytes.length) {
    if (at + 4 > bytes.length) return null;
    const key = u16(at);
    const length = u16(at + 2);
    at += 4;
    if (at + length > bytes.length) return null;
    const value = wireParam(key, bytes.slice(at, at + length));
    const name = key === 1 ? 'alpn' : key === 3 ? 'port' : `key${key}`;
    if (value === null || !addParam(params, name, value)) return null;
    at += length;
  }
  return {
    priority,
    target: labels.length === 0 ? '.' : labels.join('.').toLowerCase(),
    params,
  };
}

/** An SVCB answer in presentation form or RFC 3597 generic hex. */
export function parseSvcb(data: string): Svcb | null {
  const text = data.trim();
  return text.startsWith('\\#') ? parseWire(text) : parsePresentation(text);
}

export function normalizeSvcb(s: Svcb): string {
  const params = Object.keys(s.params)
    .sort()
    .map((key) => {
      const value = s.params[key] as string;
      return `${key}=${key === 'alpn' ? value.split(',').sort().join(',') : value}`;
    });
  return [s.priority, s.target, ...params].join(' ');
}

/** The text of a TXT answer: every quoted character-string, joined. */
export function txtText(data: string): string {
  const strings = [...data.matchAll(/"((?:[^"\\]|\\.)*)"/g)];
  if (strings.length === 0) return data;
  return strings.map((m) => (m[1] as string).replace(/\\(.)/g, '$1')).join('');
}

function normalized(data: string): string | null {
  const svcb = parseSvcb(data);
  return svcb === null ? null : normalizeSvcb(svcb);
}

export function sameAgentRecord(
  type: string,
  content: string,
  record: AgentRecord,
): boolean {
  if (type !== record.type) return false;
  if (record.type === 'TXT') return txtText(content) === record.text;
  const have = normalized(content);
  return have !== null && have === normalized(agentRecordValue(record));
}

export type DohResult =
  | {
      status: number;
      authenticated: boolean;
      answers: Array<{ type: number; data: string }>;
    }
  | { error: string };

export async function resolveDoh(
  deps: Deps,
  name: string,
  type: 'SVCB' | 'TXT',
): Promise<DohResult> {
  const failed = { error: 'lookup failed' };
  try {
    const { res, body } = await fetchJson(
      deps,
      `${DOH_URL}?name=${encodeURIComponent(name)}&type=${type}&do=1`,
      { method: 'GET', headers: { accept: 'application/dns-json' } },
      { maxAttempts: 3, retryOn403: false },
    );
    if (!res.ok || !isObj(body) || typeof body.Status !== 'number') return failed;
    const answers: Array<{ type: number; data: string }> = [];
    for (const answer of Array.isArray(body.Answer) ? body.Answer : []) {
      if (isObj(answer) && typeof answer.type === 'number' && typeof answer.data === 'string') {
        answers.push({ type: answer.type, data: answer.data });
      }
    }
    return { status: body.Status, authenticated: body.AD === true, answers };
  } catch {
    return failed;
  }
}

export function checkAgentRecord(
  result: DohResult,
  record: AgentRecord,
): { ok: boolean; detail: string } {
  const fail = (detail: string) => ({ ok: false, detail });
  if ('error' in result) return fail('lookup failed');
  if (result.status === 3) return fail('not found (NXDOMAIN)');
  if (result.status !== 0) return fail(`DNS status ${result.status}`);
  const type = record.type === 'SVCB' ? SVCB_TYPE : TXT_TYPE;
  const own = result.answers.filter((a) => a.type === type);
  const first = own[0];
  if (first === undefined) return fail('not found');
  if (!own.some((a) => sameAgentRecord(record.type, a.data, record))) {
    return fail(
      `found ${printable(first.data)}, expected ${agentRecordValue(record)}`,
    );
  }
  if (!result.authenticated) return fail('DNSSEC not validated');
  return { ok: true, detail: `${agentRecordValue(record)} (DNSSEC validated)` };
}
