/**
 * A photo for Gemini: something the user shows instead of describing it (a
 * broken part, a sketch on paper, the thing a new part must fit). It is
 * scaled down in the browser before it is sent, so a 12-megapixel phone
 * picture costs the same few hundred tokens as a screenshot, and only a small
 * thumbnail stays in the chat: the full photo is sent once and never kept.
 */

export interface Photo {
  /** JPEG, base64 without the `data:` prefix, at most {@link PHOTO_MAX} px on its long side: what Gemini sees. */
  data: string;
  /** A small JPEG data URL for the chat bubble. */
  thumb: string;
  width: number;
  height: number;
  name: string;
}

/** Gemini scales larger frames down anyway; 1024 px keeps a part's edges and holes readable. */
export const PHOTO_MAX = 1024;
/** Big enough to recognise the object in the chat, small enough to keep in session storage. */
export const THUMB_MAX = 256;

/** The size that fits `max` on the long side; never enlarged, never zero. */
export function fitSize(width: number, height: number, max: number): { width: number; height: number } {
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  const s = Math.min(1, max / Math.max(w, h));
  return { width: Math.max(1, Math.round(w * s)), height: Math.max(1, Math.round(h * s)) };
}

/** A picture the browser can decode: by type, or by name when a picker leaves the type empty. */
export const isPhotoFile = (f: { type: string; name: string }) => f.type.startsWith("image/") || /\.(jpe?g|png|webp|gif|bmp|avif)$/i.test(f.name);

/** Bytes as base64, in chunks: spreading a whole photo into one call overflows the stack. */
export function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function draw(source: CanvasImageSource, width: number, height: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  const g = c.getContext("2d");
  if (!g) throw new Error("This browser cannot draw the photo.");
  // A PNG with transparency would turn black as a JPEG: lay it on white first.
  g.fillStyle = "white";
  g.fillRect(0, 0, width, height);
  g.drawImage(source, 0, 0, width, height);
  return c;
}

/** The photo, scaled for Gemini, with a thumbnail for the chat. Phone pictures come upright (EXIF orientation). */
export async function preparePhoto(file: Blob & { name?: string }): Promise<Photo> {
  let bitmap: ImageBitmap;
  try {
    // Browsers apply the photo's EXIF orientation here, so a phone picture taken sideways arrives upright.
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("This picture could not be read. Use a JPEG or PNG photo.");
  }
  try {
    const big = fitSize(bitmap.width, bitmap.height, PHOTO_MAX);
    const canvas = draw(bitmap, big.width, big.height);
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", 0.85));
    if (!blob) throw new Error("The photo could not be prepared.");
    const data = bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
    const small = fitSize(bitmap.width, bitmap.height, THUMB_MAX);
    const thumb = draw(bitmap, small.width, small.height).toDataURL("image/jpeg", 0.8);
    return { data, thumb, width: big.width, height: big.height, name: file.name || "photo.jpg" };
  } finally {
    bitmap.close();
  }
}
