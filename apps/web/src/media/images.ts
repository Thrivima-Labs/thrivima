/**
 * R7-G: images in a document's file store, for canvases, decals and the
 * assistant. The original is kept as uploaded (by content hash); a display
 * copy (long edge 2048 px) is what the viewport draws. SVG is rasterised
 * here (the server never serves SVG back), HEIC where the browser reads it.
 */
import { api } from "../api/http";
import { uploadBlob, type BlobUploaded } from "../import/upload";

export const MAX_IMAGE_MB = 25;
/** Long edge of the copy the viewport draws. */
export const DISPLAY_EDGE = 2048;
const IMAGE_EXT = /\.(png|jpe?g|webp|gif|svg|heic|heif)$/i;

export const isImageFile = (f: { name: string; type?: string }) => IMAGE_EXT.test(f.name) || /^image\//.test(f.type ?? "");

export interface StoredImage {
  /** The original's hash. */
  image: string;
  /** The display copy's hash (the same as `image` when the original is small enough). */
  display: string;
  file_name: string;
  pixels: { width: number; height: number };
}

function canvasOf(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}

const toBlob = (c: HTMLCanvasElement, type: string, q?: number) =>
  new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("The image could not be encoded."))), type, q));

/** An SVG drawn into a PNG at most `edge` px on its long side. */
async function rasteriseSvg(file: Blob, edge: number): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const w0 = img.naturalWidth || 1024;
    const h0 = img.naturalHeight || 1024;
    const s = edge / Math.max(w0, h0);
    const c = canvasOf(Math.round(w0 * s), Math.round(h0 * s));
    c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
    return await toBlob(c, "image/png");
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function bitmap(file: Blob, what: string): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(file);
  } catch {
    throw new Error(`${what} could not be read as an image${/hei[cf]/i.test(what) ? ": this browser does not read HEIC; export it as JPEG" : ""}.`);
  }
}

/** Upload an image file for a canvas or decal: the original and, when it is large, a display copy. */
export async function storeImage(docId: string, file: File, onProgress: (sent: number, total: number) => void = () => undefined): Promise<StoredImage> {
  if (!isImageFile(file)) throw new Error(`${file.name} is not an image: use PNG, JPEG, WebP, GIF or SVG.`);
  if (file.size > MAX_IMAGE_MB << 20) throw new Error(`${file.name} is ${Math.round(file.size / (1 << 20))} MB; images up to ${MAX_IMAGE_MB} MB can be inserted. Scale it down first.`);
  let original: File = file;
  if (/\.svg$/i.test(file.name) || file.type === "image/svg+xml") {
    original = new File([await rasteriseSvg(file, 4096)], file.name.replace(/\.svg$/i, ".png"), { type: "image/png" });
  } else if (/\.hei[cf]$/i.test(file.name)) {
    const bm = await bitmap(file, file.name);
    const c = canvasOf(bm.width, bm.height);
    c.getContext("2d")!.drawImage(bm, 0, 0);
    original = new File([await toBlob(c, "image/jpeg", 0.92)], file.name.replace(/\.hei[cf]$/i, ".jpg"), { type: "image/jpeg" });
  }
  const bm = await bitmap(original, original.name);
  const pixels = { width: bm.width, height: bm.height };
  const up: BlobUploaded = await uploadBlob(docId, original, onProgress);
  let display = up.hash;
  if (Math.max(bm.width, bm.height) > DISPLAY_EDGE) {
    const s = DISPLAY_EDGE / Math.max(bm.width, bm.height);
    const c = canvasOf(Math.round(bm.width * s), Math.round(bm.height * s));
    c.getContext("2d")!.drawImage(bm, 0, 0, c.width, c.height);
    const png = /\.png$/i.test(original.name);
    const small = await toBlob(c, png ? "image/png" : "image/jpeg", 0.9);
    const name = original.name.replace(/(\.[^.]+)?$/, `.display${png ? ".png" : ".jpg"}`);
    display = (await uploadBlob(docId, new File([small], name, { type: small.type }), () => undefined)).hash;
  }
  bm.close();
  return { image: up.hash, display, file_name: original.name, pixels };
}

const blobs = new Map<string, Promise<Blob>>();

/** An uploaded file's bytes (kept for the session: they never change for a hash). */
export function fileBlob(docId: string, hash: string): Promise<Blob> {
  const key = `${docId}/${hash}`;
  let p = blobs.get(key);
  if (!p) {
    p = fetch(`/api/documents/${encodeURIComponent(docId)}/blobs/${encodeURIComponent(hash)}`, { credentials: "include" }).then((r) => {
      if (!r.ok) throw new Error(r.status === 404 ? "The image is not in this document any more." : `The image could not be loaded (${r.status}).`);
      return r.blob();
    });
    p.catch(() => blobs.delete(key));
    blobs.set(key, p);
  }
  return p;
}

/** Pixel size of an uploaded image, or null when the document has no such image. */
export async function imageInfo(docId: string, hash: string): Promise<{ width: number; height: number; name?: string } | null> {
  try {
    const d = await api<{ kind: string; name: string; original?: { width: number; height: number } }>("GET", `/documents/${encodeURIComponent(docId)}/attachments/${encodeURIComponent(hash)}`);
    return d.kind === "image" && d.original ? { ...d.original, name: d.name } : null;
  } catch {
    return null;
  }
}

/** A crop of an uploaded image (source pixels), as PNG base64 or grey bytes: what view_canvas and trace_canvas read. */
export async function renderImage(docId: string, hash: string, req: { rect?: [number, number, number, number]; edge?: number; format: "png" | "gray" }) {
  const bm = await createImageBitmap(await fileBlob(docId, hash));
  try {
    const [x, y, w, h] = req.rect ?? [0, 0, bm.width, bm.height];
    const s = Math.min(1, (req.edge ?? 1568) / Math.max(w, h));
    const c = canvasOf(Math.max(1, Math.round(w * s)), Math.max(1, Math.round(h * s)));
    const g = c.getContext("2d", { willReadFrequently: req.format === "gray" })!;
    // Transparent pixels read as paper, the background a traced drawing has.
    g.fillStyle = "white";
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(bm, x, y, w, h, 0, 0, c.width, c.height);
    if (req.format === "gray") {
      const rgba = g.getImageData(0, 0, c.width, c.height).data;
      const data = new Uint8Array(c.width * c.height);
      for (let i = 0; i < data.length; i++) data[i] = Math.round(0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2]);
      return { media_type: "application/x-gray8", data, width: c.width, height: c.height };
    }
    const url = c.toDataURL("image/png");
    return { media_type: "image/png", data: url.slice(url.indexOf(",") + 1), width: c.width, height: c.height };
  } finally {
    bm.close();
  }
}
