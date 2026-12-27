// Reads an image's intrinsic size, so content never states a width or
// height that can drift from the file. PNG and SVG only: the site's
// images are screenshots and drawings.
import { ContentError } from "./parse-markdown.ts";

export interface Size {
  width: number;
  height: number;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export function pngSize(bytes: Uint8Array, file: string): Size {
  const ok = PNG_SIGNATURE.every((b, i) => bytes[i] === b) && String.fromCharCode(...bytes.slice(12, 16)) === "IHDR";
  if (!ok) throw new ContentError(`${file}: not a PNG file`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

export function svgSize(text: string, file: string): Size {
  const tag = /<svg\b[^>]*>/.exec(text)?.[0];
  if (!tag) throw new ContentError(`${file}: no <svg> element`);
  const attr = (name: string) => new RegExp(`\\s${name}="([\\d.]+)(?:px)?"`).exec(tag)?.[1];
  const width = attr("width");
  const height = attr("height");
  if (width && height) return { width: Math.round(Number(width)), height: Math.round(Number(height)) };
  const box = /\sviewBox="[\d.-]+[\s,]+[\d.-]+[\s,]+([\d.]+)[\s,]+([\d.]+)"/.exec(tag);
  if (!box) throw new ContentError(`${file}: <svg> needs width and height, or a viewBox`);
  return { width: Math.round(Number(box[1])), height: Math.round(Number(box[2])) };
}

export function imageSize(bytes: Uint8Array, file: string): Size {
  if (/\.png$/i.test(file)) return pngSize(bytes, file);
  if (/\.svg$/i.test(file)) return svgSize(new TextDecoder().decode(bytes), file);
  throw new ContentError(`${file}: images must be .png or .svg`);
}
