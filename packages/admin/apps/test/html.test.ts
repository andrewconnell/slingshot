import { describe, expect, it } from 'vitest';
import { escapeHtml, html, isImageDataUrl } from '../shared/html';

describe('html', () => {
  it('escapes an interpolated string', () => {
    expect(html`<p>${'<img src=x onerror=alert(1)>'}</p>`.__html).toBe(
      '<p>&lt;img src=x onerror=alert(1)&gt;</p>',
    );
  });

  it('escapes quotes and ampersands, so a value cannot leave an attribute', () => {
    expect(html`<a title="${`" onclick="x' & y`}">t</a>`.__html).toBe(
      '<a title="&quot; onclick=&quot;x&#39; &amp; y">t</a>',
    );
  });

  it('inserts numbers as text', () => {
    expect(html`<b>${42}</b><i>${-1.5}</i>`.__html).toBe('<b>42</b><i>-1.5</i>');
  });

  it('inserts nested html as is, escaped exactly once', () => {
    const inner = html`<em>${'a & b'}</em>`;
    expect(html`<p>${inner}</p>`.__html).toBe('<p><em>a &amp; b</em></p>');
  });

  it('joins an array of html without separators or double escaping', () => {
    const items = ['<1>', '&2'].map((text) => html`<li>${text}</li>`);
    expect(html`<ul>${items}</ul>`.__html).toBe('<ul><li>&lt;1&gt;</li><li>&amp;2</li></ul>');
    expect(html`<ul>${[]}</ul>`.__html).toBe('<ul></ul>');
  });

  it('renders null, undefined and false as nothing', () => {
    expect(html`a${null}b${undefined}c${false}d`.__html).toBe('abcd');
  });

  it('escapes an object that only looks like html, so untrusted data cannot forge it', () => {
    const forged = JSON.parse('{"__html":"<img src=x onerror=alert(1)>"}') as unknown;
    expect(html`<p>${forged as never}</p>`.__html).toBe('<p>[object Object]</p>');
  });

  it('keeps the literal parts as written', () => {
    expect(html`<p class="muted">plain</p>`.__html).toBe('<p class="muted">plain</p>');
  });
});

describe('escapeHtml', () => {
  it('escapes the five HTML-significant characters', () => {
    expect(escapeHtml(`&<>"'`)).toBe('&amp;&lt;&gt;&quot;&#39;');
  });

  it('leaves other text alone', () => {
    expect(escapeHtml('Promo / promo ü 😀')).toBe('Promo / promo ü 😀');
  });
});

describe('isImageDataUrl', () => {
  it('accepts a base64 PNG, JPEG, GIF or WebP data URL', () => {
    expect(isImageDataUrl('data:image/png;base64,iVBORw0KGgo=')).toBe(true);
    expect(isImageDataUrl('data:image/jpeg;base64,/9j/4AAQ')).toBe(true);
    expect(isImageDataUrl('data:image/gif;base64,R0lGOD+/')).toBe(true);
    expect(isImageDataUrl('data:image/webp;base64,UklGRg==')).toBe(true);
  });

  it('refuses anything else', () => {
    expect(isImageDataUrl('https://www.example.com/a.png')).toBe(false);
    expect(isImageDataUrl('data:image/svg+xml;base64,PHN2Zz4=')).toBe(false);
    expect(isImageDataUrl('javascript:alert(1)')).toBe(false);
    expect(isImageDataUrl('data:image/png,raw')).toBe(false);
    expect(isImageDataUrl('data:image/png;base64,abc" onerror="x')).toBe(false);
    expect(isImageDataUrl('DATA:image/png;base64,iVBO')).toBe(false);
    expect(isImageDataUrl('')).toBe(false);
  });
});
