/**
 * How a design's stored picture (thumbnails.ts) fills its tile. The picture is the view as it was left: on a phone the
 * design is a small thing in the middle of the floor's lines, and an empty design is those lines alone. So the tile
 * looks for the solid part, frames it, and shows no picture at all when there is none.
 */

/** Part of a picture, in its own pixels. It may run past the edges, which are transparent. */
export interface Frame {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** More than this many times the whole picture's size is more blur than design. */
const MAX_ZOOM = 2.6;
/** Room round the design, as a share of its size. */
const ROOM = 1.32;
/** Fewer solid pixels than this are lines that happen to cross. */
const MIN_SOLID = 40;

/**
 * The part of an RGBA picture to show at `aspect` (width over height), or null when nothing solid is in it. A pixel is
 * solid when those two steps away on every side are opaque too: the floor's lines and the axes are thinner than that.
 */
export function frameOf(rgba: ArrayLike<number>, w: number, h: number, aspect: number): Frame | null {
  const opaque = (x: number, y: number) => rgba[(y * w + x) * 4 + 3] > 200;
  let x0 = w, y0 = h, x1 = -1, y1 = -1, solid = 0;
  for (let y = 2; y < h - 2; y++) {
    for (let x = 2; x < w - 2; x++) {
      if (!opaque(x, y) || !opaque(x - 2, y) || !opaque(x + 2, y) || !opaque(x, y - 2) || !opaque(x, y + 2) || !opaque(x - 2, y - 2) || !opaque(x + 2, y - 2) || !opaque(x - 2, y + 2) || !opaque(x + 2, y + 2)) continue;
      solid++;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (solid < MIN_SOLID) return null;
  const bw = x1 - x0 + 5, bh = y1 - y0 + 5;
  // A picture that is solid to its edges (an older one, with its background) is shown as it is.
  if (bw >= w - 1 && bh >= h - 1) {
    const fh = Math.min(h, w / aspect);
    return { x: (w - fh * aspect) / 2, y: (h - fh) / 2, w: fh * aspect, h: fh };
  }
  const fh = Math.max(bh * ROOM, (bw * ROOM) / aspect, h / MAX_ZOOM);
  const fw = fh * aspect;
  return { x: (x0 + x1 + 1) / 2 - fw / 2, y: (y0 + y1 + 1) / 2 - fh / 2, w: fw, h: fh };
}

/** `frameOf` for a picture's address; null when it cannot be read either. */
export async function frameOfPicture(src: string, aspect: number): Promise<(Frame & { width: number; height: number }) | null> {
  try {
    const img = new Image();
    img.src = src;
    await img.decode();
    const { naturalWidth: width, naturalHeight: height } = img;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const g = canvas.getContext("2d", { willReadFrequently: true });
    if (!g || !width || !height) return null;
    g.drawImage(img, 0, 0);
    const f = frameOf(g.getImageData(0, 0, width, height).data, width, height, aspect);
    return f && { ...f, width, height };
  } catch {
    return null;
  }
}
