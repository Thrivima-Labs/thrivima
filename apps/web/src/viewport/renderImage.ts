/**
 * "Render PNG" (the shot a designer sends a customer): the viewport as it
 * looks, at twice the pixels, without the grid, triad, view cube or origin
 * planes. Viewport.tsx draws the frames; this file holds what does not need
 * WebGL, so it is tested on its own.
 *
 * A transparent PNG comes from two frames, one over black and one over
 * white: where they agree the pixel is opaque; where they differ by the full
 * range it is background; in between (anti-aliased edges, the contact
 * shadow, AO on the ground) it is partly transparent, with its colour
 * recovered from the black frame. The canvas itself stays opaque, so nothing
 * else in the view has to change for it.
 */

export interface RenderImageOptions {
  /** Pixels per CSS pixel (default 2, clamped to what the GPU can draw). */
  scale?: number;
  /** A transparent background instead of the theme's. */
  transparent?: boolean;
}

export interface RenderedImage {
  blob: Blob;
  width: number;
  height: number;
  /** The scale the picture was drawn at, after clamping. */
  scale: number;
}

/** Straight-alpha RGBA from the same frame over black and over white. */
export function matte(overBlack: ArrayLike<number>, overWhite: ArrayLike<number>): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(new ArrayBuffer(overBlack.length));
  for (let i = 0; i < overBlack.length; i += 4) {
    // The background shows through by (white - black): average the channels against noise in one of them.
    const through = (overWhite[i] - overBlack[i] + overWhite[i + 1] - overBlack[i + 1] + overWhite[i + 2] - overBlack[i + 2]) / 3;
    const a = Math.min(255, Math.max(0, 255 - through));
    out[i + 3] = a;
    if (a === 0) continue;
    const k = 255 / a;
    out[i] = overBlack[i] * k;
    out[i + 1] = overBlack[i + 1] * k;
    out[i + 2] = overBlack[i + 2] * k;
  }
  return out;
}

/** The largest scale that keeps both sides within `maxEdge` device pixels. */
export function clampScale(want: number | undefined, cssW: number, cssH: number, maxEdge: number): number {
  const s = Math.max(1, Math.min(4, want ?? 2));
  return Math.max(0.25, Math.min(s, maxEdge / Math.max(1, cssW, cssH)));
}

/**
 * `<document>-<tab>-<yyyy-mm-dd>-<hhmm>.png` from the page title
 * ("Motor mount – Assembly 1 – Thrivima"), in safe file-name characters.
 */
export function renderFileName(title: string, at: Date = new Date()): string {
  const parts = title.split(/\s+[–-]\s+/).map((s) => s.trim()).filter((s) => s && s !== "Thrivima");
  const slug = parts.map((s) => s.normalize("NFKD").replace(/[^\w.-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "")).filter(Boolean).join("-") || "render";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${slug}-${at.getFullYear()}-${p(at.getMonth() + 1)}-${p(at.getDate())}-${p(at.getHours())}${p(at.getMinutes())}.png`;
}

/** Saves a blob as a download. */
export function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
