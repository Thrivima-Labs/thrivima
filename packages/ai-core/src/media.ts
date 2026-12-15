/**
 * R7-G: reference images (canvas, decal) for people and agents alike.
 *
 * - Placement math: where an image pixel lands on its plane and back, for
 *   the viewport, the on-canvas handles and the tools.
 * - Calibration: the one builder the Calibrate dialog and
 *   `calibrate_canvas` both call (two points, a real distance → width).
 * - Edge tracing: a grey image → closed outlines (and circles) in plane
 *   coordinates, offered for review before anything is inserted.
 * - Tools: `calibrate_canvas`, `view_canvas` (the image as the model sees
 *   it, with a pixel → sketch mapping) and `trace_canvas`. `add_canvas` and
 *   `add_decal` are the catalogue's own tools; `prepareMediaArgs` fills in
 *   what they need from the uploaded file (its pixel size).
 *
 * Image convention: pixel (u, v) from the top-left corner, v down. Plane
 * coordinates are the plane's own x, y in millimetres.
 */
import type { Document, Feature, Op, ParamValue, PartStudio, RegenView } from "./types";
import type { ApplyOutcome, ChangeInfo, ToolDef } from "./engine";
import { partStudio } from "./verify";
import type { Evaluator } from "./expr";
import type { JsonSchema } from "./schema";

export const MEDIA_KINDS: ReadonlySet<string> = new Set(["canvas", "decal"]);

type XY = [number, number];

export interface ImagePlacement {
  /** Width and height on the plane (mm). */
  width: number;
  height: number;
  /** Centre on the plane (mm). */
  x: number;
  y: number;
  /** Degrees, counter-clockwise. */
  rotation: number;
  flipH: boolean;
  flipV: boolean;
  opacity: number;
  /** The original's size in pixels. */
  px: { width: number; height: number };
}

const num = (v: ParamValue | undefined, fallback: number, evaluate?: Evaluator, vars: Record<string, string> = {}): number => {
  if (!v || v.t !== "expr") return fallback;
  if (evaluate) {
    const r = evaluate(v.v, vars);
    if (!r.error && r.value != null && Number.isFinite(r.value)) return r.value;
  }
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*(mm|deg|°)?\s*$/.exec(v.v);
  return m ? Number(m[1]) : fallback;
};

/** A canvas or decal feature's placement, or null when it has no image size yet. */
export function placementOf(params: Record<string, ParamValue>, evaluate?: Evaluator, vars: Record<string, string> = {}): ImagePlacement | null {
  const px = params.pixels?.t === "json" ? (params.pixels.v as { width?: number; height?: number } | null) : null;
  const pw = Number(px?.width ?? 0);
  const ph = Number(px?.height ?? 0);
  if (!(pw > 0 && ph > 0)) return null;
  const width = num(params.width, 100, evaluate, vars);
  return {
    width,
    height: (width * ph) / pw,
    x: num(params.x, 0, evaluate, vars),
    y: num(params.y, 0, evaluate, vars),
    rotation: num(params.rotation, 0, evaluate, vars),
    flipH: params.flip_h?.t === "bool" && params.flip_h.v,
    flipV: params.flip_v?.t === "bool" && params.flip_v.v,
    opacity: Math.min(1, Math.max(0, num(params.opacity, 0.5, evaluate, vars))),
    px: { width: pw, height: ph },
  };
}

/** Source pixel → plane point. */
export function imageToPlane(p: ImagePlacement, u: number, v: number): XY {
  let s = (u / p.px.width - 0.5) * p.width;
  let t = (0.5 - v / p.px.height) * p.height;
  if (p.flipH) s = -s;
  if (p.flipV) t = -t;
  const a = (p.rotation * Math.PI) / 180;
  const c = Math.cos(a);
  const n = Math.sin(a);
  return [p.x + s * c - t * n, p.y + s * n + t * c];
}

/** Plane point → source pixel (may be outside the image). */
export function planeToImage(p: ImagePlacement, x: number, y: number): XY {
  const a = (-p.rotation * Math.PI) / 180;
  const dx = x - p.x;
  const dy = y - p.y;
  let s = dx * Math.cos(a) - dy * Math.sin(a);
  let t = dx * Math.sin(a) + dy * Math.cos(a);
  if (p.flipH) s = -s;
  if (p.flipV) t = -t;
  return [(s / p.width + 0.5) * p.px.width, (0.5 - t / p.height) * p.px.height];
}

/** The image's corners on the plane: top-left, top-right, bottom-right, bottom-left (as the image is drawn). */
export function planeCorners(p: ImagePlacement): [XY, XY, XY, XY] {
  const { width: w, height: h } = p.px;
  return [imageToPlane(p, 0, 0), imageToPlane(p, w, 0), imageToPlane(p, w, h), imageToPlane(p, 0, h)];
}

/**
 * Calibrate (Fusion's Canvas › Calibrate): two points on the image and the
 * real distance between them give the image's width. The centre stays put.
 * `a`, `b` are source pixels.
 */
export function calibrate(p: ImagePlacement, a: XY, b: XY, distance: number): { width: number } | { error: string } {
  if (!(distance > 0)) return { error: `the distance must be more than 0 (it is ${distance})` };
  const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (d < 2) return { error: "the two points are less than 2 pixels apart on the image: pick points farther apart" };
  return { width: (distance * p.px.width) / d };
}

/** Source-pixel rectangle [x, y, w, h] covering a plane rectangle (clamped to the image), or null when they miss. */
export function cropFor(p: ImagePlacement, x0: number, y0: number, x1: number, y1: number): [number, number, number, number] | null {
  const pts = [planeToImage(p, x0, y0), planeToImage(p, x1, y0), planeToImage(p, x1, y1), planeToImage(p, x0, y1)];
  const u0 = Math.max(0, Math.floor(Math.min(...pts.map((q) => q[0]))));
  const v0 = Math.max(0, Math.floor(Math.min(...pts.map((q) => q[1]))));
  const u1 = Math.min(p.px.width, Math.ceil(Math.max(...pts.map((q) => q[0]))));
  const v1 = Math.min(p.px.height, Math.ceil(Math.max(...pts.map((q) => q[1]))));
  return u1 > u0 && v1 > v0 ? [u0, v0, u1 - u0, v1 - v0] : null;
}

/** How a crop's pixels map to the plane: plane = origin + u·u_axis + v·v_axis (mm per pixel of the crop). */
export function cropMapping(p: ImagePlacement, rect: [number, number, number, number], out: { width: number; height: number }) {
  const sx = rect[2] / out.width;
  const sy = rect[3] / out.height;
  const o = imageToPlane(p, rect[0], rect[1]);
  const ux = imageToPlane(p, rect[0] + sx, rect[1]);
  const vy = imageToPlane(p, rect[0], rect[1] + sy);
  const r = (n: number) => Math.round(n * 1e6) / 1e6;
  return { origin: [r(o[0]), r(o[1])] as XY, u_axis: [r(ux[0] - o[0]), r(ux[1] - o[1])] as XY, v_axis: [r(vy[0] - o[0]), r(vy[1] - o[1])] as XY };
}

/** Bounding box of a sketch's points and circles, in its plane coordinates. */
export function sketchExtent(f: Feature): { x0: number; y0: number; x1: number; y1: number } | null {
  const g = f.params.geometry?.t === "json" ? (f.params.geometry.v as { points?: { id: string; x: number; y: number }[]; entities?: { type: string; center?: string; r?: number; rx?: number; ry?: number }[] }) : null;
  if (!g?.points?.length) return null;
  const at = new Map(g.points.map((q) => [q.id, q] as const));
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const take = (x: number, y: number, r = 0) => {
    x0 = Math.min(x0, x - r);
    y0 = Math.min(y0, y - r);
    x1 = Math.max(x1, x + r);
    y1 = Math.max(y1, y + r);
  };
  for (const q of g.points) take(q.x, q.y);
  for (const e of g.entities ?? []) {
    const c = e.center ? at.get(e.center) : undefined;
    if (c) take(c.x, c.y, Math.max(e.r ?? 0, e.rx ?? 0, e.ry ?? 0));
  }
  return Number.isFinite(x0) ? { x0, y0, x1, y1 } : null;
}

// ------------------------------------------------------------------ tracing

export interface GrayImage {
  width: number;
  height: number;
  /** One byte per pixel, row by row. */
  data: Uint8Array;
}

export interface TraceOptions {
  /** 0–255; pixels darker than this are the part. Default: Otsu's threshold. */
  threshold?: number;
  /** Trace light shapes on a dark background. */
  invert?: boolean;
  /** Smallest outline kept, as a fraction of the image area (default 0.0005). */
  minArea?: number;
  /** Simplification tolerance in pixels (default 1.5). */
  tolerance?: number;
  /** Outlines kept, largest first (default 40). */
  maxLoops?: number;
}

export interface TraceLoop {
  /** Vertices in image pixels, closed (the last joins the first). */
  points: XY[];
  /** Enclosed area in square pixels. */
  area: number;
  /** A hole in a larger outline. */
  hole: boolean;
  /** Set when the outline is a circle (a drilled hole, a boss). */
  circle?: { center: XY; radius: number };
}

/** Otsu's threshold of a grey image. */
export function otsu(img: GrayImage): number {
  const hist = new Array<number>(256).fill(0);
  for (const v of img.data) hist[v]++;
  const total = img.data.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0;
  let wB = 0;
  let best = 0;
  let at = 127;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) ** 2;
    if (between > best) {
      best = between;
      // Halfway between the two classes' means: a flat optimum (two clean levels) does not hug either side.
      at = (mB + mF) / 2;
    }
  }
  return at;
}

function blur(img: GrayImage): Float32Array {
  const { width: w, height: h, data } = img;
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      let n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          s += data[yy * w + xx];
          n++;
        }
      }
      out[y * w + x] = s / n;
    }
  }
  return out;
}

function shoelace(pts: readonly XY[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

function distToSegment(p: XY, a: XY, b: XY): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function douglasPeucker(pts: readonly XY[], tol: number): XY[] {
  if (pts.length < 3) return [...pts];
  let worst = 0;
  let at = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = distToSegment(pts[i], pts[0], pts[pts.length - 1]);
    if (d > worst) {
      worst = d;
      at = i;
    }
  }
  if (worst <= tol) return [pts[0], pts[pts.length - 1]];
  const left = douglasPeucker(pts.slice(0, at + 1), tol);
  return [...left.slice(0, -1), ...douglasPeucker(pts.slice(at), tol)];
}

/** A closed outline simplified: split at the point farthest from the first, each half simplified. */
export function simplifyLoop(pts: readonly XY[], tol: number): XY[] {
  if (pts.length < 4) return [...pts];
  let far = 0;
  let best = -1;
  for (let i = 1; i < pts.length; i++) {
    const d = Math.hypot(pts[i][0] - pts[0][0], pts[i][1] - pts[0][1]);
    if (d > best) {
      best = d;
      far = i;
    }
  }
  const a = douglasPeucker(pts.slice(0, far + 1), tol);
  const b = douglasPeucker([...pts.slice(far), pts[0]], tol);
  return [...a.slice(0, -1), ...b.slice(0, -1)];
}

function fitCircle(pts: readonly XY[]): { center: XY; radius: number } | undefined {
  if (pts.length < 12) return undefined;
  const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
  const cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  const radii = pts.map((p) => Math.hypot(p[0] - cx, p[1] - cy));
  const r = radii.reduce((s, x) => s + x, 0) / radii.length;
  const dev = Math.max(...radii.map((x) => Math.abs(x - r)));
  // Pixel outlines are staircases: allow a pixel, or 7 % of the radius.
  return r >= 3 && dev <= Math.max(1.2, 0.07 * r) ? { center: [cx, cy], radius: r } : undefined;
}

/**
 * The outlines of the dark (or, inverted, light) shapes of a grey image:
 * thresholded, then followed along pixel edges, simplified, and circles
 * recognised. Largest first; holes are marked.
 */
export function traceGray(img: GrayImage, o: TraceOptions = {}): { loops: TraceLoop[]; threshold: number } {
  const { width: w, height: h } = img;
  const smooth = blur(img);
  const threshold = o.threshold ?? otsu(img);
  const fg = new Uint8Array(w * h);
  for (let i = 0; i < fg.length; i++) fg[i] = (o.invert ? smooth[i] > threshold : smooth[i] < threshold) ? 1 : 0;
  const at = (x: number, y: number) => (x >= 0 && y >= 0 && x < w && y < h ? fg[y * w + x] : 0);
  const W = w + 1;
  // Directed pixel edges with the shape on the right (y down); at most two leave a vertex.
  const out1 = new Int32Array(W * (h + 1)).fill(-1);
  const out2 = new Int32Array(W * (h + 1)).fill(-1);
  const add = (ax: number, ay: number, bx: number, by: number) => {
    const a = ay * W + ax;
    if (out1[a] < 0) out1[a] = by * W + bx;
    else out2[a] = by * W + bx;
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!fg[y * w + x]) continue;
      if (!at(x, y - 1)) add(x, y, x + 1, y);
      if (!at(x + 1, y)) add(x + 1, y, x + 1, y + 1);
      if (!at(x, y + 1)) add(x + 1, y + 1, x, y + 1);
      if (!at(x - 1, y)) add(x, y + 1, x, y);
    }
  }
  const raw: XY[][] = [];
  for (let start = 0; start < out1.length; start++) {
    while (out1[start] >= 0 || out2[start] >= 0) {
      const pts: XY[] = [];
      let v = start;
      let dir: XY = [0, 0];
      for (let guard = 0; guard < 4 * W * (h + 1); guard++) {
        pts.push([v % W, Math.floor(v / W)]);
        let next: number;
        if (out1[v] >= 0 && out2[v] >= 0) {
          // A saddle: take the right turn, so diagonal pixels stay separate shapes.
          const turn = (t: number) => {
            const d: XY = [(t % W) - (v % W), Math.floor(t / W) - Math.floor(v / W)];
            return dir[0] * d[1] - dir[1] * d[0];
          };
          next = turn(out1[v]) >= turn(out2[v]) ? out1[v] : out2[v];
          if (next === out1[v]) out1[v] = -1;
          else out2[v] = -1;
        } else if (out1[v] >= 0) {
          next = out1[v];
          out1[v] = -1;
        } else if (out2[v] >= 0) {
          next = out2[v];
          out2[v] = -1;
        } else break;
        dir = [(next % W) - (v % W), Math.floor(next / W) - Math.floor(v / W)];
        v = next;
        if (v === start) break;
      }
      if (pts.length >= 4) raw.push(pts);
    }
  }
  const minArea = (o.minArea ?? 0.0005) * w * h;
  const tol = o.tolerance ?? 1.5;
  const sized = raw.map((pts) => ({ pts, signed: shoelace(pts) })).filter((l) => Math.abs(l.signed) >= Math.max(4, minArea));
  sized.sort((a, b) => Math.abs(b.signed) - Math.abs(a.signed));
  const outerSign = Math.sign(sized[0]?.signed ?? 1);
  const loops = sized.slice(0, o.maxLoops ?? 40).map(({ pts, signed }): TraceLoop => {
    const circle = fitCircle(pts);
    return { points: simplifyLoop(pts, tol), area: Math.abs(signed), hole: Math.sign(signed) !== outerSign, ...(circle ? { circle } : {}) };
  });
  return { loops, threshold };
}

/** `create_sketch` shapes for traced outlines, in plane coordinates: circles as circles, the rest as closed polylines. */
export function traceShapes(loops: readonly TraceLoop[], toPlane: (u: number, v: number) => XY, scale: number): Record<string, unknown>[] {
  const r3 = (n: number) => Math.round(n * 1000) / 1000;
  return loops.map((l, i) => {
    if (l.circle) {
      const c = toPlane(l.circle.center[0], l.circle.center[1]);
      return { type: "circle", id: `t${i + 1}`, center: [r3(c[0]), r3(c[1])], diameter: r3(2 * l.circle.radius * scale) };
    }
    return { type: "polyline", id: `t${i + 1}`, closed: true, points: l.points.map((p) => toPlane(p[0], p[1]).map(r3) as XY) };
  });
}

// ------------------------------------------------------------------ host and tools

export interface ImageInfo {
  width: number;
  height: number;
  name?: string;
}

export interface RenderedImage {
  /** `image/png`, or `application/x-gray8` for grey levels. */
  media_type: string;
  /** PNG: base64. Grey: the bytes. */
  data: string | Uint8Array;
  width: number;
  height: number;
}

/** What the media tools need beyond an EngineHost: the document's uploaded images. */
export interface MediaHost {
  doc(): Document;
  tabId(): string;
  regen(): RegenView | null;
  evaluate?: Evaluator;
  apply(op: Op, change: ChangeInfo): Promise<ApplyOutcome>;
  readOnlyReason?(): string | null;
  /** The pixel size of an uploaded image by content hash; null when the document has no such image. */
  imageInfo?(hash: string): Promise<ImageInfo | null>;
  /** A crop of an uploaded image (source pixels), scaled so its long edge is at most `edge`. */
  renderImage?(hash: string, req: { rect?: [number, number, number, number]; edge?: number; format: "png" | "gray" }): Promise<RenderedImage>;
}

const studioOf = (h: MediaHost): PartStudio | null => partStudio(h.doc(), h.tabId());

/**
 * Before `add_canvas` / `add_decal` (and edits that change the image):
 * check the image is in the document and record its pixel size, which the
 * placement needs. Returns the arguments to use or the error to report.
 */
export async function prepareMediaArgs(host: Pick<MediaHost, "imageInfo">, args: Record<string, unknown>, partial = false): Promise<{ ok: true; args: Record<string, unknown> } | { ok: false; error: string }> {
  const image = typeof args.image === "string" ? args.image.trim() : "";
  if (!image) {
    if (partial) return { ok: true, args };
    return { ok: false, error: "image is required: the content hash of an image uploaded to this document (in the app, list_attachments gives the hashes of the images attached to the chat; over MCP pass image_path)." };
  }
  const px = args.pixels as { width?: number; height?: number } | undefined;
  if (px && Number(px.width) > 0 && Number(px.height) > 0) return { ok: true, args };
  if (!host.imageInfo) return { ok: false, error: "This host cannot read uploaded images; pass pixels: { width, height } of the image." };
  const info = await host.imageInfo(image);
  if (!info) return { ok: false, error: `No image with hash ${image} in this document. Upload it first (attach it to the chat, Insert image, or MCP image_path).` };
  return { ok: true, args: { ...args, image, pixels: { width: info.width, height: info.height }, ...(args.file_name || !info.name ? {} : { file_name: info.name }) } };
}

const FEATURE: JsonSchema = { type: "string", minLength: 1, description: "Canvas or decal feature id or name" };
const POINT: JsonSchema = { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 };

function findMedia(host: MediaHost, key: unknown): { f?: Feature; error?: string } {
  const p = studioOf(host);
  if (!p) return { error: "This tab is not a Component." };
  const all = Object.values(p.features).filter((f) => MEDIA_KINDS.has(f.kind));
  const k = String(key ?? "").trim();
  const f = all.find((x) => x.id === k) ?? all.find((x) => x.name.toLowerCase() === k.toLowerCase());
  if (f) return { f };
  return { error: `No canvas or decal ${JSON.stringify(k)}; there are: ${all.map((x) => `${x.name} (${x.id})`).join(", ") || "none (add one with add_canvas)"}.` };
}

function placementFor(host: MediaHost, f: Feature): ImagePlacement | { error: string } {
  const vars = studioOf(host)?.variables ?? {};
  const pl = placementOf(f.params, host.evaluate, vars);
  return pl ?? { error: `${f.name} has no image size: set its image again (edit_feature params.image) so its pixel size is read.` };
}

const imageHash = (f: Feature) => (f.params.image?.t === "text" ? f.params.image.v : "");

/** Tools for reference images; MCP and the in-app assistant both list them through the engine. */
export function mediaTools(host: MediaHost): ToolDef[] {
  return [
    {
      name: "calibrate_canvas",
      description: "Scale a canvas (or decal) so the distance between two points on its image matches a known real-world distance while keeping the image's centre fixed. Give the points in plane coordinates (mm, as the image is placed now: read them off view_canvas's mapping) or in source pixels (a_px, b_px).",
      parameters: { type: "object", properties: { feature: FEATURE, a: { ...POINT, description: "First point, plane x, y (mm)" }, b: { ...POINT, description: "Second point, plane x, y (mm)" }, a_px: { ...POINT, description: "First point, image pixels u, v from the top-left" }, b_px: { ...POINT, description: "Second point, image pixels" }, distance: { type: ["number", "string"], description: "The real distance between them, mm (or \"2 in\")" } }, required: ["feature", "distance"], additionalProperties: false },
      mutates: true,
      async run(args) {
        const { f, error } = findMedia(host, args.feature);
        if (!f) return { ok: false, error: error! };
        const pl = placementFor(host, f);
        if ("error" in pl) return { ok: false, error: pl.error };
        const pick = (plane: unknown, px: unknown): XY | null => (Array.isArray(px) ? (px as XY) : Array.isArray(plane) ? planeToImage(pl, (plane as XY)[0], (plane as XY)[1]) : null);
        const a = pick(args.a, args.a_px);
        const b = pick(args.b, args.b_px);
        if (!a || !b) return { ok: false, error: "Give two points: a and b (plane mm) or a_px and b_px (image pixels)." };
        let distance = typeof args.distance === "number" ? args.distance : NaN;
        if (typeof args.distance === "string") {
          const r = host.evaluate?.(/[a-z]/i.test(args.distance) ? args.distance : `${args.distance} mm`, studioOf(host)?.variables ?? {});
          distance = r?.value ?? Number.parseFloat(args.distance);
        }
        const c = calibrate(pl, a, b, distance);
        if ("error" in c) return { ok: false, error: `${f.name} was not calibrated: ${c.error}.` };
        const tab = host.tabId();
        const r6 = (n: number) => Math.round(n * 1e6) / 1e6;
        const ops: Op[] = [
          { op: "set_param", tab, feature: f.id, key: "width", value: { t: "expr", v: `${r6(c.width)} mm` } },
          { op: "set_param", tab, feature: f.id, key: "calibration", value: { t: "json", v: { a: a.map(r6), b: b.map(r6), distance: r6(distance) } } },
        ] as Op[];
        const out = await host.apply({ op: "batch", ops } as Op, { kind: "edit", features: [f.id], label: `Calibrated ${f.name}` });
        if (!out.ok) return { ok: false, error: out.error ?? "The change was not kept." };
        return { ok: true, summary: `${f.name} is now ${r6(c.width)} mm wide (${r6(distance)} mm between the two points).`, width_mm: r6(c.width), height_mm: r6((c.width * pl.px.height) / pl.px.width) };
      },
    },
    {
      name: "view_canvas",
      description: "See a canvas or decal's image as it lies on its plane, for tracing or measuring a part from a photo or drawing. Crop to a sketch's extent (sketch), a plane rectangle (rect: [x0, y0, x1, y1] mm) or the whole image. Returns the image and its mapping: the plane point of crop pixel (u, v) is origin + u·u_axis + v·v_axis (mm).",
      parameters: { type: "object", properties: { feature: FEATURE, sketch: { type: "string", description: "Crop to this sketch's extent (id or name), with a margin" }, rect: { type: "array", items: { type: "number" }, minItems: 4, maxItems: 4, description: "Plane rectangle x0, y0, x1, y1 (mm)" }, edge: { type: "integer", minimum: 64, maximum: 1568, description: "Long edge of the returned image in pixels (default 1024)" } }, required: ["feature"], additionalProperties: false },
      async run(args) {
        const { f, error } = findMedia(host, args.feature);
        if (!f) return { ok: false, error: error! };
        if (!host.renderImage) return { ok: false, error: "Images cannot be read here." };
        const pl = placementFor(host, f);
        if ("error" in pl) return { ok: false, error: pl.error };
        let rect: [number, number, number, number] | null = [0, 0, pl.px.width, pl.px.height];
        if (args.sketch) {
          const p = studioOf(host);
          const key = String(args.sketch).toLowerCase();
          const sk = p && Object.values(p.features).find((x) => x.kind === "sketch" && (x.id === args.sketch || x.name.toLowerCase() === key));
          if (!sk) return { ok: false, error: `No sketch ${JSON.stringify(args.sketch)}.` };
          const e = sketchExtent(sk);
          if (e) {
            const m = Math.max(5, 0.1 * Math.max(e.x1 - e.x0, e.y1 - e.y0));
            rect = cropFor(pl, e.x0 - m, e.y0 - m, e.x1 + m, e.y1 + m);
          }
        } else if (Array.isArray(args.rect)) {
          const [x0, y0, x1, y1] = args.rect as number[];
          rect = cropFor(pl, Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1));
        }
        if (!rect) return { ok: false, error: "That region does not overlap the image." };
        const img = await host.renderImage(imageHash(f), { rect, edge: Number(args.edge ?? 1024), format: "png" });
        const mapping = cropMapping(pl, rect, img);
        return {
          ok: true,
          summary: `${f.name}: ${img.width}×${img.height} px of the image (source pixels ${rect.join(", ")}), ${Math.round(pl.width * 100) / 100} mm wide on the plane.`,
          mapping: { ...mapping, units: "mm, plane coordinates (a sketch on the same plane uses them)" },
          image: { media_type: img.media_type, data: typeof img.data === "string" ? img.data : "" },
        };
      },
    },
    {
      name: "trace_canvas",
      description: "Suggest sketch geometry traced from a canvas image: the outlines of the dark shapes (invert for light ones) on a plain background, simplified, with round holes as circles, in plane coordinates. Nothing is added: review the shapes (view_canvas), then pass them to create_sketch on the canvas's plane. Works best on a calibrated, high-contrast photo or scan.",
      parameters: { type: "object", properties: { feature: FEATURE, rect: { type: "array", items: { type: "number" }, minItems: 4, maxItems: 4, description: "Only this plane rectangle x0, y0, x1, y1 (mm)" }, threshold: { type: "number", minimum: 0, maximum: 255, description: "Grey level between part and background; default automatic (Otsu)" }, invert: { type: "boolean", description: "Trace light shapes on a dark background" }, tolerance_mm: { type: "number", exclusiveMinimum: 0, description: "Largest deviation of the simplified outline, mm (default about 2 image pixels)" }, max_shapes: { type: "integer", minimum: 1, maximum: 60, description: "Largest outlines kept (default 20)" } }, required: ["feature"], additionalProperties: false },
      async run(args) {
        const { f, error } = findMedia(host, args.feature);
        if (!f) return { ok: false, error: error! };
        if (f.kind !== "canvas") return { ok: false, error: "Trace a canvas, not a decal." };
        if (!host.renderImage) return { ok: false, error: "Images cannot be read here." };
        const pl = placementFor(host, f);
        if ("error" in pl) return { ok: false, error: pl.error };
        let rect: [number, number, number, number] | null = [0, 0, pl.px.width, pl.px.height];
        if (Array.isArray(args.rect)) {
          const [x0, y0, x1, y1] = args.rect as number[];
          rect = cropFor(pl, Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1));
        }
        if (!rect) return { ok: false, error: "That region does not overlap the image." };
        const img = await host.renderImage(imageHash(f), { rect, edge: 800, format: "gray" });
        const data = typeof img.data === "string" ? Uint8Array.from(atob(img.data), (c) => c.charCodeAt(0)) : img.data;
        const sx = rect[2] / img.width;
        const sy = rect[3] / img.height;
        const mmPerPx = (pl.width / pl.px.width) * sx;
        const tolPx = typeof args.tolerance_mm === "number" ? args.tolerance_mm / mmPerPx : 1.5;
        const traced = traceGray({ width: img.width, height: img.height, data }, { threshold: args.threshold as number | undefined, invert: !!args.invert, tolerance: tolPx, maxLoops: Number(args.max_shapes ?? 20) });
        const toPlane = (u: number, v: number) => imageToPlane(pl, rect![0] + u * sx, rect![1] + v * sy);
        const shapes = traceShapes(traced.loops, toPlane, mmPerPx);
        if (!shapes.length) return { ok: false, error: "Nothing was traced: try invert (light part on dark), a threshold, or a rect around the part." };
        const plane = f.params.plane?.t === "refs" ? f.params.plane.v[0] ?? "plane:top" : "plane:top";
        return {
          ok: true,
          summary: `${shapes.length} outline${shapes.length === 1 ? "" : "s"} traced (${traced.loops.filter((l) => l.circle).length} circles, ${traced.loops.filter((l) => l.hole).length} holes) at grey level ${Math.round(traced.threshold)}. Review, then create_sketch with create_sketch's plane and entities.`,
          shapes: shapes.map((s, i) => ({ ...s, hole: traced.loops[i].hole, area_mm2: Math.round(traced.loops[i].area * mmPerPx * mmPerPx * 10) / 10 })),
          create_sketch: { plane, entities: shapes },
        };
      },
    },
  ];
}
