/**
 * Small pictures of parts for the Insert dialog (plan 4.9 task 8): a flat-
 * shaded isometric of the mesh painted on a 2D canvas, back to front. No
 * WebGL context per picture (browsers allow only a handful), and pictures
 * are cached by geometry, so the dialog shows them at once the next time.
 */

/** One triangle on the picture: its corners in pixels and how lit it is (0 to 1). */
export interface FlatTriangle { pts: [number, number, number, number, number, number]; light: number }

// Seen from the front-right and above (Z is up), lit from over the viewer's left shoulder.
const EYE = norm([1, -1.2, 0.9]);
const LIGHT = norm([0.35, -0.9, 1]);
const UP: V = [0, 0, 1];

type V = [number, number, number];
function norm(v: V): V {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/**
 * The mesh's triangles projected into a `size` × `size` picture with
 * `margin` px round it, ordered back to front. Pure, so tests can read it.
 */
export function flatShade(positions: Float32Array, indices: Uint32Array | null | undefined, size: number, margin = 2): FlatTriangle[] {
  const fwd: V = [-EYE[0], -EYE[1], -EYE[2]];
  const right = norm(cross(fwd, UP));
  const up = cross(right, fwd);
  const n = positions.length / 3;
  const sx = new Float32Array(n), sy = new Float32Array(n), sz = new Float32Array(n);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < n; i++) {
    const p: V = [positions[3 * i], positions[3 * i + 1], positions[3 * i + 2]];
    sx[i] = dot(p, right);
    sy[i] = dot(p, up);
    sz[i] = dot(p, fwd);
    x0 = Math.min(x0, sx[i]); x1 = Math.max(x1, sx[i]); y0 = Math.min(y0, sy[i]); y1 = Math.max(y1, sy[i]);
  }
  if (!n || !Number.isFinite(x0)) return [];
  const span = Math.max(x1 - x0, y1 - y0) || 1;
  const k = (size - 2 * margin) / span;
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const px = (i: number) => size / 2 + (sx[i] - cx) * k;
  // Screen y grows downwards.
  const py = (i: number) => size / 2 - (sy[i] - cy) * k;
  const tri = indices ?? Uint32Array.from({ length: n }, (_, i) => i);
  const out: (FlatTriangle & { depth: number })[] = [];
  for (let t = 0; t + 2 < tri.length; t += 3) {
    const [a, b, c] = [tri[t], tri[t + 1], tri[t + 2]];
    const pa: V = [positions[3 * a], positions[3 * a + 1], positions[3 * a + 2]];
    const pb: V = [positions[3 * b], positions[3 * b + 1], positions[3 * b + 2]];
    const pc: V = [positions[3 * c], positions[3 * c + 1], positions[3 * c + 2]];
    const nrm = cross([pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]], [pc[0] - pa[0], pc[1] - pa[1], pc[2] - pa[2]]);
    const len = Math.hypot(nrm[0], nrm[1], nrm[2]);
    if (len < 1e-12) continue;
    // Winding is not trusted: a face is lit by how squarely it meets the light, whichever way it points.
    const light = Math.abs(dot(nrm, LIGHT)) / len;
    out.push({ pts: [px(a), py(a), px(b), py(b), px(c), py(c)], light, depth: (sz[a] + sz[b] + sz[c]) / 3 });
  }
  out.sort((p, q) => q.depth - p.depth);
  return out.map(({ pts, light }) => ({ pts, light }));
}

/** Above this many triangles a picture is not worth the time it takes; the dialog keeps the part glyph. */
export const MAX_TRIANGLES = 150_000;

const cache = new Map<string, string>();

/** A cached picture, or undefined when it has not been painted yet. */
export const cachedThumbnail = (key: string) => cache.get(key);

/**
 * Paints the part at `css` px (at the screen's pixel ratio) in `colour`, any
 * CSS colour, and caches it as a data URL under `key`. Returns null when the
 * mesh is empty or too big, or there is no 2D canvas.
 */
export function paintThumbnail(key: string, positions: Float32Array, indices: Uint32Array | null | undefined, css: number, colour: string): string | null {
  const hit = cache.get(key);
  if (hit) return hit;
  if ((indices?.length ?? positions.length / 3) / 3 > MAX_TRIANGLES) return null;
  const ratio = Math.min(2, Math.max(1, globalThis.devicePixelRatio || 1));
  const size = Math.round(css * ratio);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const base = rgbOf(ctx, colour);
  const tris = flatShade(positions, indices, size, Math.round(2 * ratio));
  if (!tris.length) return null;
  for (const { pts, light } of tris) {
    // Faces turned away keep 45 % of the colour, so the silhouette never goes black.
    const f = 0.45 + 0.55 * light;
    ctx.fillStyle = ctx.strokeStyle = `rgb(${Math.round(base[0] * f)} ${Math.round(base[1] * f)} ${Math.round(base[2] * f)})`;
    ctx.beginPath();
    ctx.moveTo(pts[0], pts[1]);
    ctx.lineTo(pts[2], pts[3]);
    ctx.lineTo(pts[4], pts[5]);
    ctx.closePath();
    ctx.fill();
    // A hairline in the same colour closes the seams antialiasing leaves between neighbours.
    ctx.lineWidth = 0.6;
    ctx.stroke();
  }
  const url = canvas.toDataURL("image/png");
  cache.set(key, url);
  return url;
}

/** Any CSS colour (a token's value) as RGB, read back from one painted pixel. */
function rgbOf(ctx: CanvasRenderingContext2D, colour: string): [number, number, number] {
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillStyle = colour;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
  ctx.clearRect(0, 0, 1, 1);
  return a ? [r, g, b] : [152, 162, 174];
}
