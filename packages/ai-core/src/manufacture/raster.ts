/**
 * A small software renderer for instruction pictures: orthographic, flat
 * shaded, z-buffered, outlined where one part meets another. It exists so the
 * same picture comes out in the app, the MCP server (Node, no GPU, no canvas)
 * and the tests; the viewport's WebGL renderer cannot run headless. Drawn at
 * twice the size and averaged down, so edges are smooth.
 */
import type { M16 } from "../assembly";
import type { Vec3 } from "../types";

export interface RenderItem {
  positions: ArrayLike<number>;
  indices: ArrayLike<number>;
  /** Row-major 4×4 pose of the part. */
  transform: M16;
  /** Explode offset added after the pose, mm. */
  offset: Vec3;
  /** sRGB 0..255. */
  color: [number, number, number];
  /** Drawn with an outline (default true). */
  outline?: boolean;
}

export interface RenderOptions {
  width: number;
  height: number;
  /** Where the camera looks from, degrees: azimuth about Z from −Y, elevation above the XY plane. */
  azimuth?: number;
  elevation?: number;
  /** The volume to frame, so every page of a set has the same scale. */
  bounds: { min: Vec3; max: Vec3 };
  /** Arrows in model space, drawn on top. */
  arrows?: { from: Vec3; to: Vec3; color?: [number, number, number] }[];
  background?: [number, number, number];
  supersample?: number;
}

export interface Image { width: number; height: number; rgb: Uint8Array }

type V = Vec3;
const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: V): V => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** The camera: right, up and forward (away from the viewer) unit vectors. */
export function camera(azimuth = -35, elevation = 28): { r: V; u: V; f: V } {
  const az = (azimuth * Math.PI) / 180, el = (elevation * Math.PI) / 180;
  // The viewer sits at (sin az · cos el, −cos az · cos el, sin el) looking at the origin.
  const eye: V = [Math.sin(az) * Math.cos(el) * -1, -Math.cos(az) * Math.cos(el), Math.sin(el)];
  const f = unit([-eye[0], -eye[1], -eye[2]]);
  const r = unit(cross(f, [0, 0, 1]));
  return { r, u: cross(r, f), f };
}

export function render(items: readonly RenderItem[], o: RenderOptions): Image {
  const ss = o.supersample ?? 2;
  const W = o.width * ss, H = o.height * ss;
  const cam = camera(o.azimuth, o.elevation);
  const bg = o.background ?? [255, 255, 255];
  // Frame: project the eight corners of the bounds, fit with a margin.
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const x of [o.bounds.min[0], o.bounds.max[0]]) for (const y of [o.bounds.min[1], o.bounds.max[1]]) for (const z of [o.bounds.min[2], o.bounds.max[2]]) {
    const p: V = [x, y, z];
    const a = dot(p, cam.r), b = dot(p, cam.u);
    x0 = Math.min(x0, a); x1 = Math.max(x1, a); y0 = Math.min(y0, b); y1 = Math.max(y1, b);
  }
  const margin = 0.07;
  const sc = Math.min((W * (1 - 2 * margin)) / Math.max(x1 - x0, 1e-6), (H * (1 - 2 * margin)) / Math.max(y1 - y0, 1e-6));
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const toScreen = (p: V): [number, number, number] => [W / 2 + (dot(p, cam.r) - cx) * sc, H / 2 - (dot(p, cam.u) - cy) * sc, dot(p, cam.f)];
  const depth = new Float32Array(W * H).fill(Infinity);
  const ids = new Int32Array(W * H).fill(-1);
  const col = new Uint8Array(W * H * 3);
  for (let i = 0; i < W * H; i++) { col[3 * i] = bg[0]; col[3 * i + 1] = bg[1]; col[3 * i + 2] = bg[2]; }
  // Light from the viewer's upper left, a little ambient.
  const light = unit([-cam.f[0] * 0.8 - cam.r[0] * 0.4 + cam.u[0] * 0.5, -cam.f[1] * 0.8 - cam.r[1] * 0.4 + cam.u[1] * 0.5, -cam.f[2] * 0.8 - cam.r[2] * 0.4 + cam.u[2] * 0.5]);
  items.forEach((it, id) => {
    const t = it.transform, pos = it.positions, idx = it.indices;
    const nv = pos.length / 3;
    const world: V[] = new Array(nv);
    const scr: [number, number, number][] = new Array(nv);
    for (let i = 0; i < nv; i++) {
      const x = pos[3 * i], y = pos[3 * i + 1], z = pos[3 * i + 2];
      const w: V = [t[0] * x + t[1] * y + t[2] * z + t[3] + it.offset[0], t[4] * x + t[5] * y + t[6] * z + t[7] + it.offset[1], t[8] * x + t[9] * y + t[10] * z + t[11] + it.offset[2]];
      world[i] = w;
      scr[i] = toScreen(w);
    }
    for (let k = 0; k + 2 < idx.length; k += 3) {
      const ia = idx[k], ib = idx[k + 1], ic = idx[k + 2];
      const A = scr[ia], B = scr[ib], C = scr[ic];
      const minX = Math.max(0, Math.floor(Math.min(A[0], B[0], C[0]))), maxX = Math.min(W - 1, Math.ceil(Math.max(A[0], B[0], C[0])));
      const minY = Math.max(0, Math.floor(Math.min(A[1], B[1], C[1]))), maxY = Math.min(H - 1, Math.ceil(Math.max(A[1], B[1], C[1])));
      if (minX > maxX || minY > maxY) continue;
      const area = (B[0] - A[0]) * (C[1] - A[1]) - (B[1] - A[1]) * (C[0] - A[0]);
      if (Math.abs(area) < 1e-9) continue;
      // Two-sided shading: the normal turned toward the viewer, so a mesh wound the wrong way still reads.
      let n = unit(cross(sub(world[ib], world[ia]), sub(world[ic], world[ia])));
      if (dot(n, cam.f) > 0) n = [-n[0], -n[1], -n[2]];
      const shade = 0.38 + 0.62 * Math.max(0, dot(n, light));
      const r = Math.min(255, it.color[0] * shade), g = Math.min(255, it.color[1] * shade), b = Math.min(255, it.color[2] * shade);
      const inv = 1 / area;
      for (let py = minY; py <= maxY; py++) {
        for (let px = minX; px <= maxX; px++) {
          const sx = px + 0.5, sy = py + 0.5;
          const w0 = ((B[0] - sx) * (C[1] - sy) - (B[1] - sy) * (C[0] - sx)) * inv;
          const w1 = ((C[0] - sx) * (A[1] - sy) - (C[1] - sy) * (A[0] - sx)) * inv;
          const w2 = 1 - w0 - w1;
          if (w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6) continue;
          const z = w0 * A[2] + w1 * B[2] + w2 * C[2];
          const o2 = py * W + px;
          if (z < depth[o2]) {
            depth[o2] = z;
            ids[o2] = it.outline === false ? -2 : id;
            col[3 * o2] = r; col[3 * o2 + 1] = g; col[3 * o2 + 2] = b;
          }
        }
      }
    }
  });
  // Outlines: a pixel whose neighbour is another part, or the background, or far in front or behind.
  const zr = Math.max(1e-6, (Math.abs(x1 - x0) + Math.abs(y1 - y0)) / 2) * 0.02;
  const edge = new Uint8Array(W * H);
  for (let y = 0; y < H - 1; y++) for (let x = 0; x < W - 1; x++) {
    const a = y * W + x;
    for (const b of [a + 1, a + W]) {
      if (ids[a] < -1 || ids[b] < -1) continue;
      if ((ids[a] === -1) !== (ids[b] === -1) || (ids[a] !== ids[b] && ids[a] >= 0 && ids[b] >= 0) || (ids[a] >= 0 && Math.abs(depth[a] - depth[b]) > zr)) {
        // The nearer pixel carries the line.
        edge[depth[a] <= depth[b] ? a : b] = 1;
      }
    }
  }
  const line = [38, 44, 58];
  for (let i = 0; i < W * H; i++) if (edge[i] && ids[i] >= 0) { col[3 * i] = line[0]; col[3 * i + 1] = line[1]; col[3 * i + 2] = line[2]; }
  // Arrows on top.
  for (const a of o.arrows ?? []) arrow(col, W, H, toScreen(a.from), toScreen(a.to), a.color ?? [217, 70, 0], ss);
  // Down to the asked size.
  const out = new Uint8Array(o.width * o.height * 3);
  for (let y = 0; y < o.height; y++) for (let x = 0; x < o.width; x++) {
    for (let c = 0; c < 3; c++) {
      let s = 0;
      for (let dy = 0; dy < ss; dy++) for (let dx = 0; dx < ss; dx++) s += col[3 * ((y * ss + dy) * W + x * ss + dx) + c];
      out[3 * (y * o.width + x) + c] = Math.round(s / (ss * ss));
    }
  }
  return { width: o.width, height: o.height, rgb: out };
}

function arrow(col: Uint8Array, W: number, H: number, a: [number, number, number], b: [number, number, number], color: [number, number, number], ss: number) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const L = Math.hypot(dx, dy);
  if (L < 3 * ss) return;
  const ux = dx / L, uy = dy / L;
  const width = 2.2 * ss, head = Math.min(L * 0.5, 14 * ss);
  const put = (x: number, y: number, c: [number, number, number]) => {
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const i = Math.floor(y) * W + Math.floor(x);
    col[3 * i] = c[0]; col[3 * i + 1] = c[1]; col[3 * i + 2] = c[2];
  };
  const stem = L - head * 0.7;
  const minX = Math.floor(Math.min(a[0], b[0]) - head), maxX = Math.ceil(Math.max(a[0], b[0]) + head);
  const minY = Math.floor(Math.min(a[1], b[1]) - head), maxY = Math.ceil(Math.max(a[1], b[1]) + head);
  for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
    const px = x + 0.5 - a[0], py = y + 0.5 - a[1];
    const along = px * ux + py * uy, across = Math.abs(-px * uy + py * ux);
    const inStem = along >= 0 && along <= stem && across <= width / 2;
    const inHead = along > stem - head * 0.3 && along <= L && across <= ((L - along) / head) * head * 0.45;
    if (inStem || inHead) put(x, y, color);
  }
}

/** The bounds of every item at every offset it will be drawn at: one framing for the whole set. */
export function boundsOf(items: readonly { positions: ArrayLike<number>; transform: M16; offsets: Vec3[] }[]): { min: Vec3; max: Vec3 } {
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const it of items) {
    const t = it.transform, pos = it.positions;
    // The corners of the mesh's own box carry it through the pose.
    let lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < pos.length; i += 3) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], pos[i + k]); hi[k] = Math.max(hi[k], pos[i + k]); }
    if (!isFinite(lo[0])) continue;
    for (const x of [lo[0], hi[0]]) for (const y of [lo[1], hi[1]]) for (const z of [lo[2], hi[2]]) {
      const w: V = [t[0] * x + t[1] * y + t[2] * z + t[3], t[4] * x + t[5] * y + t[6] * z + t[7], t[8] * x + t[9] * y + t[10] * z + t[11]];
      for (const off of it.offsets) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], w[k] + off[k]); max[k] = Math.max(max[k], w[k] + off[k]); }
    }
  }
  if (!isFinite(min[0])) return { min: [0, 0, 0], max: [1, 1, 1] };
  return { min, max };
}
