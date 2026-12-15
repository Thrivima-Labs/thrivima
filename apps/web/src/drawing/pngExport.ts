/**
 * PNG export of a sheet: the sheet's SVG rasterised by the browser at a
 * chosen resolution. Loaded on demand (a dynamic import from the export
 * command), so it costs nothing until someone exports a PNG.
 */

/** Browsers refuse or blank canvases past roughly this many pixels (Safari's limit is the lowest). */
export const MAX_PIXELS = 16_777_216;
/** The widest side any current browser draws. */
export const MAX_SIDE = 16_384;

/** The sheet's size in mm, from the SVG's width and height attributes. */
export function svgSizeMm(svg: string): [number, number] | null {
  const head = svg.slice(0, svg.indexOf(">") + 1);
  const w = /\bwidth="([\d.]+)mm"/.exec(head);
  const h = /\bheight="([\d.]+)mm"/.exec(head);
  return w && h ? [parseFloat(w[1]), parseFloat(h[1])] : null;
}

/**
 * The pixel size for a sheet at `dpi`, and the dpi it really gets: a large
 * sheet at a high resolution is scaled down to what the browser can draw,
 * rather than failing.
 */
export function rasterSize(mm: [number, number], dpi: number): { width: number; height: number; dpi: number } {
  let d = dpi;
  const px = (v: number) => (v / 25.4) * d;
  const side = Math.max(px(mm[0]), px(mm[1]));
  if (side > MAX_SIDE) d *= MAX_SIDE / side;
  const area = px(mm[0]) * px(mm[1]);
  if (area > MAX_PIXELS) d *= Math.sqrt(MAX_PIXELS / area);
  return { width: Math.max(1, Math.floor(px(mm[0]))), height: Math.max(1, Math.floor(px(mm[1]))), dpi: d };
}

let crcTable: Uint32Array | null = null;
function crc32(bytes: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (const b of bytes) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * `png` with a pHYs chunk saying `dpi`, so the image prints at the sheet's
 * real size (canvas output carries no resolution). It goes right after IHDR,
 * which the PNG format requires to come first.
 */
export function withDpi(png: Uint8Array, dpi: number): Uint8Array {
  const IHDR_END = 8 + 4 + 4 + 13 + 4;
  if (png.length < IHDR_END || png[12] !== 0x49 || png[13] !== 0x48 || png[14] !== 0x44 || png[15] !== 0x52) return png;
  const ppm = Math.round(dpi / 0.0254);
  const chunk = new Uint8Array(4 + 4 + 9 + 4);
  const v = new DataView(chunk.buffer);
  v.setUint32(0, 9);
  chunk.set([0x70, 0x48, 0x59, 0x73], 4); // "pHYs"
  v.setUint32(8, ppm);
  v.setUint32(12, ppm);
  chunk[16] = 1; // unit: metre
  v.setUint32(17, crc32(chunk.subarray(4, 17)));
  const out = new Uint8Array(png.length + chunk.length);
  out.set(png.subarray(0, IHDR_END), 0);
  out.set(chunk, IHDR_END);
  out.set(png.subarray(IHDR_END), IHDR_END + chunk.length);
  return out;
}

/** Rasterises a sheet's SVG on white paper at `dpi` (or less, for a sheet too big to draw at it). */
export async function sheetPng(svg: string, dpi: number): Promise<{ blob: Blob; dpi: number; width: number; height: number }> {
  const mm = svgSizeMm(svg);
  if (!mm) throw new Error("The sheet has no size to rasterise.");
  const size = rasterSize(mm, dpi);
  // The image's own size is the target, so the browser rasterises the vectors at full resolution instead of scaling a small bitmap.
  const sized = svg.replace(/^<svg([^>]*?)\bwidth="[\d.]+mm" height="[\d.]+mm"/, `<svg$1width="${size.width}" height="${size.height}"`);
  const url = URL.createObjectURL(new Blob([sized], { type: "image/svg+xml" }));
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const g = canvas.getContext("2d");
    if (!g) throw new Error("This browser could not make an image of that size. Try a lower resolution.");
    // check-ui-allow raw-hex: the exported sheet is white paper, whatever the app theme
    g.fillStyle = "#fff";
    g.fillRect(0, 0, size.width, size.height);
    g.drawImage(img, 0, 0, size.width, size.height);
    const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, "image/png"));
    if (!blob) throw new Error("This browser could not make an image of that size. Try a lower resolution.");
    const bytes = withDpi(new Uint8Array(await blob.arrayBuffer()), size.dpi);
    return { blob: new Blob([bytes as BlobPart], { type: "image/png" }), ...size };
  } finally {
    URL.revokeObjectURL(url);
  }
}
