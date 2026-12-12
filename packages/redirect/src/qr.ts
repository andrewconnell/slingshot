import { renderSVG } from 'uqr';

/** The QR code for `text` as an SVG document. */
export function qrSvg(text: string): string {
  return renderSVG(text, { ecc: 'M', border: 2 });
}

/** The QR code of a short URL; it never changes for a slug. */
export function qrResponse(shortUrl: string): Response {
  return new Response(qrSvg(shortUrl), {
    headers: {
      'content-type': 'image/svg+xml',
      'cache-control': 'public, max-age=86400',
    },
  });
}
