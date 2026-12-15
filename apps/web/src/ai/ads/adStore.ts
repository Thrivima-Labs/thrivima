/**
 * The pictures behind Generate image cards, kept in memory for this session:
 * four PNGs are far too big for the chat history in local storage. A card
 * whose pictures are gone (after a reload) says so and offers new ones.
 */
import type { ImagePart } from "./nanoBanana";

const images = new Map<string, { blob: Blob; url: string }>();
const references = new Map<string, ImagePart>();
/** Cards made in this session; any other card's pictures are gone. */
const live = new Set<string>();

export function markAdLive(entry: string): void {
  live.add(entry);
  changed();
}
export const isAdLive = (entry: string) => live.has(entry);
const listeners = new Set<() => void>();
let version = 0;

const key = (entry: string, i: number) => `${entry}:${i}`;
const changed = () => {
  version++;
  for (const l of [...listeners]) l();
};

export function putAdImage(entry: string, i: number, blob: Blob): void {
  const k = key(entry, i);
  const old = images.get(k);
  if (old) URL.revokeObjectURL(old.url);
  images.set(k, { blob, url: URL.createObjectURL(blob) });
  changed();
}

export const getAdImage = (entry: string, i: number) => images.get(key(entry, i)) ?? null;

export const putAdReference = (entry: string, ref: ImagePart) => void references.set(entry, ref);
export const getAdReference = (entry: string) => references.get(entry) ?? null;

export function subscribeAdImages(cb: () => void): () => void {
  listeners.add(cb);
  return () => void listeners.delete(cb);
}
export const adImagesVersion = () => version;

/** Base64 image bytes as a Blob. */
export function blobOf(img: ImagePart): Blob {
  const bin = atob(img.data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: img.mimeType });
}

/** A Blob as base64, for the API. */
export async function base64Of(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
