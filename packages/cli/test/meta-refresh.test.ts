import { describe, expect, it } from 'vitest';
import { metaRefreshUrl } from '../src/meta-refresh.ts';

const page = (tag: string) => `<html><head><title>x</title>${tag}</head></html>`;
const DEST = 'https://www.example.com/?a=1&b=2';

describe('metaRefreshUrl', () => {
  it.each([
    ['<meta http-equiv="refresh" content="0; url=https://www.example.com/?a=1&amp;b=2">', DEST],
    ["<META CONTENT='0;URL=https://www.example.com/?a=1&#38;b=2' HTTP-EQUIV='Refresh' />", DEST],
    [`<meta http-equiv=refresh content="0; url='https://www.example.com/?a=1&#x26;b=2'">`, DEST],
    ['<meta http-equiv="refresh" content="0; url=https://e.com/?q=&amp;amp;">', 'https://e.com/?q=&amp;'],
    ['<meta http-equiv="refresh" content="0; url=https://e.com/first" content="0; url=https://e.com/second">', 'https://e.com/first'],
  ])('reads %s', (tag, url) => {
    expect(metaRefreshUrl(page(tag))).toBe(url);
  });

  it.each([
    '',
    '<meta charset="utf-8">',
    '<meta http-equiv="refresh">',
    '<meta http-equiv="refresh" content="30">',
    '<meta http-equiv="refresh" content="0; url=">',
    '<!-- <meta http-equiv="refresh" content="0; url=https://e.com/"> -->',
  ])('finds nothing in %s', (tag) => {
    expect(metaRefreshUrl(page(tag))).toBeNull();
  });

  it('leaves an unknown or out-of-range reference as it is', () => {
    const tag = '<meta http-equiv="refresh" content="0; url=https://e.com/?a=1&copy=2&#x110000;">';
    expect(metaRefreshUrl(page(tag))).toBe('https://e.com/?a=1&copy=2&#x110000;');
  });
});
