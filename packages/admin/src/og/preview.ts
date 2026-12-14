import { ApiFailure } from '../service/errors';
import { fetchOgImage, fetchOpenGraph, type OgData } from './fetch';
import type { OgPreview } from './schemas';

/**
 * The link editor's OpenGraph preview: the destination's card, when one
 * is named, and the image (the given one, else the card's) as a data
 * URL. Nothing is stored. Both fetches follow ADR 0015.
 */
export async function previewOpenGraph(query: {
  destination?: string;
  image?: string;
}): Promise<OgPreview> {
  if (query.destination === undefined && query.image === undefined) {
    throw new ApiFailure(400, 'invalid_request', 'Name a destination or an image.');
  }
  let og: OgData | null = null;
  let failure: string | null = null;
  if (query.destination !== undefined) {
    ({ og, failure } = await fetchOpenGraph(query.destination));
  }
  const imageUrl = query.image ?? og?.image ?? null;
  if (imageUrl === null) {
    return { og, failure, image: null, imageFailure: null };
  }
  const { image, failure: imageFailure } = await fetchOgImage(imageUrl);
  return { og, failure, image, imageFailure };
}
