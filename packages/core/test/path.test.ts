import { describe, expect, it } from 'vitest';
import { parsePath } from '../src/path';

describe('parsePath', () => {
  it('parses the root', () => {
    expect(parsePath('/')).toEqual({ kind: 'root' });
  });

  it('parses a link and keeps case', () => {
    expect(parsePath('/7YpFM7')).toEqual({ kind: 'link', slug: '7YpFM7' });
  });

  it('ignores one trailing slash', () => {
    expect(parsePath('/7YpFM7/')).toEqual({ kind: 'link', slug: '7YpFM7' });
  });

  it('parses a preview', () => {
    expect(parsePath('/abc+')).toEqual({ kind: 'preview', slug: 'abc' });
    expect(parsePath('/abc+/')).toEqual({ kind: 'preview', slug: 'abc' });
  });

  it('rejects a doubled plus', () => {
    // `+` is not a slug character, so `abc+` is not a valid slug
    expect(parsePath('/abc++')).toEqual({ kind: 'invalid' });
  });

  it('is case-sensitive about the +qr suffix', () => {
    expect(parsePath('/abc+QR')).toEqual({ kind: 'invalid' });
  });

  it('ignores a trailing slash after +qr', () => {
    expect(parsePath('/abc+qr/')).toEqual({ kind: 'qr', slug: 'abc' });
  });

  it('does not read an encoded plus as the qr suffix', () => {
    expect(parsePath('/abc%2Bqr')).toEqual({ kind: 'invalid' });
  });

  it('parses a QR code', () => {
    expect(parsePath('/abc+qr')).toEqual({ kind: 'qr', slug: 'abc' });
  });

  it('parses a well-known name', () => {
    expect(parsePath('/.well-known/api-catalog')).toEqual({
      kind: 'well-known',
      name: 'api-catalog',
    });
    expect(parsePath('/.well-known/ai-catalog.json/')).toEqual({
      kind: 'well-known',
      name: 'ai-catalog.json',
    });
  });

  it.each([
    '/.well-known',
    '/.well-known/',
    '/.well-known//',
    '/.well-known/a/b',
    '/.well-known/mcp/server-card.json',
  ])('treats %s as invalid', (p) => {
    expect(parsePath(p)).toEqual({ kind: 'invalid' });
  });

  it('decodes a percent-encoded slug', () => {
    expect(parsePath('/a%7Eb')).toEqual({ kind: 'link', slug: 'a~b' });
  });

  it.each([
    '/a/b',
    '/a%2Bb',
    '/a%2Fb',
    '/abc%2B',
    '/%E0%A4%A',
    '/.hidden',
    '/.hidden+',
    '/+',
    '/+qr',
    '//',
    '//a',
    '/a b',
    '/%C3%A9',
    '/a%20b',
    '',
    'abc',
    `/${'a'.repeat(129)}`,
  ])('treats %j as invalid', (p) => {
    expect(parsePath(p)).toEqual({ kind: 'invalid' });
  });

  it('accepts a 128 character slug', () => {
    const slug = 'a'.repeat(128);
    expect(parsePath(`/${slug}`)).toEqual({ kind: 'link', slug });
  });
});
