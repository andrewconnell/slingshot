import { describe, expect, it } from 'vitest';
import { EVENT_BLOBS, toDataPoint } from '../src/events';
import type { ClickEvent } from '../src/events';

const EVENT: ClickEvent = {
  hostname: 'aconn.me',
  path: '7YpFM7',
  linkId: 'link-1',
  outcome: 'redirect',
  country: 'NL',
  referrerHost: 'news.example.com',
  browser: 'Chrome',
  os: 'Windows',
  device: 'desktop',
  bot: 'human',
};

describe('toDataPoint', () => {
  it('maps an event to blobs in EVENT_BLOBS order', () => {
    expect(EVENT_BLOBS).toEqual([
      'hostname',
      'path',
      'linkId',
      'outcome',
      'country',
      'referrerHost',
      'browser',
      'os',
      'device',
      'bot',
    ]);
    expect(toDataPoint(EVENT)).toEqual({
      blobs: [
        'aconn.me',
        '7YpFM7',
        'link-1',
        'redirect',
        'NL',
        'news.example.com',
        'Chrome',
        'Windows',
        'desktop',
        'human',
      ],
      doubles: [1],
      indexes: ['aconn.me'],
    });
  });

  it('writes a null link id as an empty blob', () => {
    expect(toDataPoint({ ...EVENT, linkId: null }).blobs?.[2]).toBe('');
  });

  it('cuts a 300-character path to 256', () => {
    const point = toDataPoint({ ...EVENT, path: 'a'.repeat(300) });
    expect(point.blobs?.[1]).toBe('a'.repeat(256));
  });

  it('cuts a 120-character hostname index to 96', () => {
    const hostname = 'h'.repeat(120);
    const point = toDataPoint({ ...EVENT, hostname });
    expect(point.indexes).toEqual(['h'.repeat(96)]);
    expect(point.blobs?.[0]).toBe(hostname);
  });
});
