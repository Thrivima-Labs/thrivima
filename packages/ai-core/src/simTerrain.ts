/**
 * Interactive MuJoCo heightfield terrain & 3D scene mesh importer.
 *
 * - Procedural terrains: Mars (craters, dunes, rocks, level landing pad),
 *   Lunar, Rolling Hills, Bumpy Suspension Track, and Test Ramps.
 * - Custom scene import: rasterizes imported binary/ASCII `.stl` or `.obj`
 *   3D terrain meshes (or grayscale PNG/JPG heightmaps) into MuJoCo's native
 *   `<hfield>` binary format (`int32 nrow, int32 ncol, float32[nrow*ncol]`)
 *   so concave craters, valleys, and rocky slopes collide accurately with
 *   robot wheels and feet.
 * - Produces an exact 1:1 triangulated Three.js preview mesh (mm, Z-up) with
 *   elevation-graded vertex colors so visual rendering matches MuJoCo contact.
 */

export type SimTerrainPreset = "mars" | "lunar" | "hills" | "bumpy_track" | "ramps" | "custom";

export interface SimTerrainConfig {
  preset: SimTerrainPreset;
  /** Total X span in mm (default 20000 = 20 m). */
  size_x_mm: number;
  /** Total Y span in mm (default 20000 = 20 m). */
  size_y_mm: number;
  /** Max elevation range in mm (default 600 = 0.6 m). */
  max_height_mm: number;
  /** Grid resolution per side (16..128, default 64). */
  grid: number;
  /** Deterministic procedural seed (default 42). */
  seed?: number;
  /** Contact friction `[sliding, torsional, rolling]`. */
  friction?: [number, number, number];
  /** Base hex colour (e.g. `"#b85d3b"` for Mars). */
  color?: string;
  /** For `preset: "custom"`: base64-encoded Uint8Array (`grid * grid`, row-major, 0..255). */
  heights_u8_b64?: string;
  /** Optional filename of imported terrain scene (`.stl`, `.obj`, `.png`). */
  source_name?: string;
}

export interface TerrainPresetMeta {
  preset: SimTerrainPreset;
  label: string;
  description: string;
  defaultColor: string;
  defaultGravityZ: number;
  defaultFriction: [number, number, number];
  defaultMaxHeightMm: number;
}

export const TERRAIN_PRESETS: readonly TerrainPresetMeta[] = [
  {
    preset: "mars",
    label: "Mars Terrain",
    description: "Martian regolith with impact craters, wind dunes, rocks, and a flat spawn zone.",
    defaultColor: "#b85d3b",
    defaultGravityZ: -3.721,
    defaultFriction: [0.85, 0.01, 0.002],
    defaultMaxHeightMm: 650,
  },
  {
    preset: "lunar",
    label: "Lunar Surface",
    description: "Sharp lunar craters and rolling highland regolith under 1/6 g.",
    defaultColor: "#8b8f98",
    defaultGravityZ: -1.62,
    defaultFriction: [0.75, 0.01, 0.002],
    defaultMaxHeightMm: 700,
  },
  {
    preset: "hills",
    label: "Rolling Hills",
    description: "Smooth multi-frequency terrain for gradeability and traction testing.",
    defaultColor: "#5c7c4e",
    defaultGravityZ: -9.81,
    defaultFriction: [1.0, 0.005, 0.001],
    defaultMaxHeightMm: 750,
  },
  {
    preset: "bumpy_track",
    label: "Suspension Test Track",
    description: "Staggered moguls and washboard ripples for rocker-bogie and suspension tests.",
    defaultColor: "#6d7480",
    defaultGravityZ: -9.81,
    defaultFriction: [1.05, 0.005, 0.001],
    defaultMaxHeightMm: 220,
  },
  {
    preset: "ramps",
    label: "Climbable Slopes & Plateaus",
    description: "Progressive 10° and 20° test ramps leading onto elevated plateaus.",
    defaultColor: "#78808c",
    defaultGravityZ: -9.81,
    defaultFriction: [1.1, 0.005, 0.001],
    defaultMaxHeightMm: 900,
  },
];

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function presetMetaOf(p: SimTerrainPreset): TerrainPresetMeta {
  return TERRAIN_PRESETS.find((x) => x.preset === p) ?? TERRAIN_PRESETS[0];
}

export function normalizeTerrainConfig(raw: unknown): SimTerrainConfig | null | undefined {
  if (raw === null) return null;
  if (!raw || typeof raw !== "object") return undefined;
  const o = raw as Record<string, unknown>;
  const preset: SimTerrainPreset =
    o.preset === "mars" ||
    o.preset === "lunar" ||
    o.preset === "hills" ||
    o.preset === "bumpy_track" ||
    o.preset === "ramps" ||
    o.preset === "custom"
      ? o.preset
      : "mars";
  const meta = presetMetaOf(preset);
  const grid = typeof o.grid === "number" && Number.isFinite(o.grid) ? Math.round(clamp(o.grid, 16, 128)) : 64;
  const size_x_mm = typeof o.size_x_mm === "number" && Number.isFinite(o.size_x_mm) ? clamp(o.size_x_mm, 500, 200_000) : 20_000;
  const size_y_mm = typeof o.size_y_mm === "number" && Number.isFinite(o.size_y_mm) ? clamp(o.size_y_mm, 500, 200_000) : 20_000;
  const max_height_mm =
    typeof o.max_height_mm === "number" && Number.isFinite(o.max_height_mm)
      ? clamp(o.max_height_mm, 10, 50_000)
      : meta.defaultMaxHeightMm;
  const seed = typeof o.seed === "number" && Number.isFinite(o.seed) ? Math.floor(o.seed) : 42;
  const fr = Array.isArray(o.friction) && o.friction.length >= 3 && o.friction.every((n) => typeof n === "number" && Number.isFinite(n))
    ? ([Math.max(0, Number(o.friction[0])), Math.max(0, Number(o.friction[1])), Math.max(0, Number(o.friction[2]))] as [number, number, number])
    : [...meta.defaultFriction] as [number, number, number];
  const color = typeof o.color === "string" && /^#[0-9a-fA-F]{6}$/.test(o.color.trim()) ? o.color.trim() : meta.defaultColor;
  const heights_u8_b64 = typeof o.heights_u8_b64 === "string" && o.heights_u8_b64.length > 0 ? o.heights_u8_b64 : undefined;
  const source_name = typeof o.source_name === "string" && o.source_name.trim() ? o.source_name.trim() : undefined;
  return {
    preset,
    size_x_mm,
    size_y_mm,
    max_height_mm,
    grid,
    seed,
    friction: fr,
    color,
    ...(heights_u8_b64 ? { heights_u8_b64 } : {}),
    ...(source_name ? { source_name } : {}),
  };
}

// ------------------------------------------------------------------ base64 helpers (Node + browser)

export function encodeU8Base64(bytes: Uint8Array): string {
  const g = globalThis as { Buffer?: { from(b: ArrayBufferLike, off: number, len: number): { toString(enc: string): string } } };
  if (g.Buffer) return g.Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

export function decodeU8Base64(b64: string): Uint8Array {
  const g = globalThis as { Buffer?: { from(s: string, enc: string): Uint8Array } };
  if (g.Buffer) return new Uint8Array(g.Buffer.from(b64, "base64"));
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// ------------------------------------------------------------------ deterministic PRNG & value noise

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(1e-9, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function hash2(ix: number, iy: number, seed: number): number {
  let h = (ix * 374761393 + iy * 668265263 + seed * 1442695041) | 0;
  h = (h ^ (h >>> 13)) * 1274126177;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function valueNoise2D(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy, seed);
  const b = hash2(ix + 1, iy, seed);
  const c = hash2(ix, iy + 1, seed);
  const d = hash2(ix + 1, iy + 1, seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

function fbm(x: number, y: number, seed: number, octaves = 4): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += amp * valueNoise2D(x * freq, y * freq, seed + o * 1013);
    norm += amp;
    amp *= 0.5;
    freq *= 2.02;
  }
  return sum / norm;
}

// ------------------------------------------------------------------ heightfield generator

export interface TerrainGrid {
  nrow: number;
  ncol: number;
  /** Row-major `[row * ncol + col]`, normalized `[0, 1]` (row 0 = -Y, col 0 = -X). */
  data: Float32Array;
  /** Height at world `(0, 0)` in mm (used to place `<geom pos="0 0 -centerZ"/>` so the robot spawns cleanly on top!). */
  centerZMm: number;
}

export function generateTerrainGrid(cfg: SimTerrainConfig): TerrainGrid {
  const n = clamp(Math.round(cfg.grid), 16, 128);
  const data = new Float32Array(n * n);

  if (cfg.preset === "custom" && cfg.heights_u8_b64) {
    const u8 = decodeU8Base64(cfg.heights_u8_b64);
    const len = Math.min(data.length, u8.length);
    for (let i = 0; i < len; i++) data[i] = u8[i] / 255;
  } else {
    const seed = cfg.seed ?? 42;
    const rng = mulberry32(seed);

    // Pre-generate craters for Mars/Lunar presets (outside the central spawn landing pad).
    const craters: { cx: number; cy: number; r: number; depth: number; rim: number }[] = [];
    if (cfg.preset === "mars" || cfg.preset === "lunar") {
      const count = cfg.preset === "lunar" ? 18 : 12;
      for (let i = 0; i < count; i++) {
        const cx = (rng() * 1.7 - 0.85);
        const cy = (rng() * 1.7 - 0.85);
        const r = 0.08 + rng() * (cfg.preset === "lunar" ? 0.18 : 0.16);
        if (Math.hypot(cx, cy) < r + 0.18) continue; // Keep landing pad flat!
        craters.push({ cx, cy, r, depth: 0.28 + rng() * 0.25, rim: 0.10 + rng() * 0.08 });
      }
    }
    const rocks: { cx: number; cy: number; r: number; h: number }[] = [];
    if (cfg.preset === "mars") {
      for (let i = 0; i < 24; i++) {
        const cx = rng() * 1.8 - 0.9;
        const cy = rng() * 1.8 - 0.9;
        if (Math.hypot(cx, cy) < 0.22) continue;
        rocks.push({ cx, cy, r: 0.025 + rng() * 0.04, h: 0.14 + rng() * 0.18 });
      }
    }

    let minH = Infinity;
    let maxH = -Infinity;
    const raw = new Float32Array(n * n);
    for (let row = 0; row < n; row++) {
      const ny = (row / (n - 1)) * 2 - 1; // -1..+1
      for (let col = 0; col < n; col++) {
        const nx = (col / (n - 1)) * 2 - 1; // -1..+1
        const rOrigin = Math.hypot(nx, ny);
        // Smooth flat landing pad within radius 0.15 so the robot always spawns level & stable.
        const padBlend = smoothstep(0.10, 0.24, rOrigin);
        let h = 0.45;

        if (cfg.preset === "mars") {
          const dunes = 0.22 * Math.sin(nx * 5.2 + ny * 2.1 + seed * 0.1) + 0.35 * (fbm(nx * 2.5 + 4, ny * 2.5 + 4, seed, 4) - 0.5);
          const grit = 0.08 * (fbm(nx * 10, ny * 10, seed + 77, 3) - 0.5);
          let cSum = 0;
          for (const c of craters) {
            const d = Math.hypot(nx - c.cx, ny - c.cy) / c.r;
            if (d < 1.35) {
              if (d < 0.85) cSum -= c.depth * Math.cos((d / 0.85) * (Math.PI / 2));
              else cSum += c.rim * Math.sin(((1.35 - d) / 0.5) * Math.PI);
            }
          }
          for (const rk of rocks) {
            const d = Math.hypot(nx - rk.cx, ny - rk.cy) / rk.r;
            if (d < 1) cSum += rk.h * (1 - d * d);
          }
          h = 0.45 + padBlend * (dunes + grit + cSum);
        } else if (cfg.preset === "lunar") {
          const base = 0.35 * (fbm(nx * 3 + 2, ny * 3 + 2, seed, 4) - 0.5);
          let cSum = 0;
          for (const c of craters) {
            const d = Math.hypot(nx - c.cx, ny - c.cy) / c.r;
            if (d < 1.3) {
              if (d < 0.85) cSum -= c.depth * (1 - (d / 0.85) * (d / 0.85));
              else cSum += c.rim * Math.sin(((1.3 - d) / 0.45) * Math.PI);
            }
          }
          h = 0.5 + padBlend * (base + cSum);
        } else if (cfg.preset === "hills") {
          h = 0.45 + padBlend * (0.4 * Math.sin(nx * 3.1) * Math.cos(ny * 2.7) + 0.35 * (fbm(nx * 2.2, ny * 2.2, seed, 3) - 0.5));
        } else if (cfg.preset === "bumpy_track") {
          const mogul = 0.45 * Math.sin(nx * 16) * Math.cos(ny * 12) + 0.25 * Math.sin((nx + ny) * 20);
          h = 0.5 + padBlend * mogul;
        } else if (cfg.preset === "ramps") {
          // Two climbable ramps along +X (gentle) and +Y (steeper) onto flat plateaus.
          const rampX = smoothstep(0.18, 0.65, nx) * 0.55;
          const rampY = smoothstep(0.18, 0.52, ny) * 0.9;
          const rampNeg = smoothstep(0.18, 0.6, -nx) * 0.35;
          h = Math.max(rampX, rampY, rampNeg);
        }

        raw[row * n + col] = h;
        if (h < minH) minH = h;
        if (h > maxH) maxH = h;
      }
    }

    const span = maxH - minH;
    if (span > 1e-6) {
      for (let i = 0; i < raw.length; i++) data[i] = clamp((raw[i] - minH) / span, 0, 1);
    } else {
      data.fill(0);
    }
  }

  // Bilinear elevation at exact center (0, 0).
  const mid = (n - 1) * 0.5;
  const i0 = Math.floor(mid);
  const i1 = Math.min(n - 1, i0 + 1);
  const f = mid - i0;
  const c00 = data[i0 * n + i0];
  const c10 = data[i0 * n + i1];
  const c01 = data[i1 * n + i0];
  const c11 = data[i1 * n + i1];
  const centerNorm = (c00 * (1 - f) + c10 * f) * (1 - f) + (c01 * (1 - f) + c11 * f) * f;
  return {
    nrow: n,
    ncol: n,
    data,
    centerZMm: centerNorm * cfg.max_height_mm,
  };
}

/**
 * MuJoCo binary `<hfield>` format:
 *   int32 nrow | int32 ncol | float32[nrow * ncol] (little-endian, normalized [0, 1]).
 */
export function writeMuJoCoHfield(nrow: number, ncol: number, data: Float32Array): Uint8Array {
  const buf = new ArrayBuffer(8 + nrow * ncol * 4);
  const view = new DataView(buf);
  view.setInt32(0, nrow, true);
  view.setInt32(4, ncol, true);
  let off = 8;
  for (let i = 0; i < nrow * ncol; i++) {
    view.setFloat32(off, clamp(data[i] ?? 0, 0, 1), true);
    off += 4;
  }
  return new Uint8Array(buf);
}

/** Build exact 1:1 Three.js heightfield geometry (mm, Z-up, centered so world (0,0) rests at z=0). */
export function buildTerrainThreeData(cfg: SimTerrainConfig): {
  positions: Float32Array;
  colors: Float32Array;
  indices: Uint32Array;
} {
  const { nrow, ncol, data, centerZMm } = generateTerrainGrid(cfg);
  const positions = new Float32Array(nrow * ncol * 3);
  const colors = new Float32Array(nrow * ncol * 3);
  const hex = (cfg.color ?? presetMetaOf(cfg.preset).defaultColor).replace(/^#/, "");
  const br = parseInt(hex.slice(0, 2), 16) / 255 || 0.72;
  const bg = parseInt(hex.slice(2, 4), 16) / 255 || 0.36;
  const bb = parseInt(hex.slice(4, 6), 16) / 255 || 0.23;

  const halfX = cfg.size_x_mm * 0.5;
  const halfY = cfg.size_y_mm * 0.5;

  for (let r = 0; r < nrow; r++) {
    const y = -halfY + (r / (nrow - 1)) * cfg.size_y_mm;
    for (let c = 0; c < ncol; c++) {
      const x = -halfX + (c / (ncol - 1)) * cfg.size_x_mm;
      const hNorm = data[r * ncol + c];
      const z = hNorm * cfg.max_height_mm - centerZMm;
      const idx = (r * ncol + c) * 3;
      positions[idx] = x;
      positions[idx + 1] = y;
      positions[idx + 2] = z;
      // Subtle elevation shading: darker in basins/craters, brighter on ridges.
      const shade = 0.72 + hNorm * 0.45;
      colors[idx] = clamp(br * shade, 0, 1);
      colors[idx + 1] = clamp(bg * shade, 0, 1);
      colors[idx + 2] = clamp(bb * shade, 0, 1);
    }
  }

  const quads = (nrow - 1) * (ncol - 1);
  const indices = new Uint32Array(quads * 6);
  let k = 0;
  for (let r = 0; r < nrow - 1; r++) {
    for (let c = 0; c < ncol - 1; c++) {
      const a = r * ncol + c;
      const b = a + 1;
      const d = (r + 1) * ncol + c;
      const e = d + 1;
      indices[k++] = a; indices[k++] = b; indices[k++] = e;
      indices[k++] = a; indices[k++] = e; indices[k++] = d;
    }
  }
  return { positions, colors, indices };
}

// ------------------------------------------------------------------ 3D mesh (.stl / .obj) -> heightfield importer

/** Parse binary or ASCII STL, or Wavefront OBJ, into raw triangle vertex positions. */
export function parseTerrainMeshBytes(bytes: Uint8Array, filename: string): Float32Array {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".obj")) {
    const text = new TextDecoder().decode(bytes);
    const verts: number[] = [];
    const tris: number[] = [];
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line.startsWith("v ")) {
        const p = line.split(/\s+/);
        if (p.length >= 4) verts.push(Number(p[1]), Number(p[2]), Number(p[3]));
      } else if (line.startsWith("f ")) {
        const p = line.split(/\s+/).slice(1);
        const idx = p.map((tok) => {
          const i = parseInt(tok.split("/")[0], 10);
          return i < 0 ? verts.length / 3 + i : i - 1;
        });
        for (let i = 1; i + 1 < idx.length; i++) {
          for (const k of [idx[0], idx[i], idx[i + 1]]) {
            const base = k * 3;
            tris.push(verts[base] ?? 0, verts[base + 1] ?? 0, verts[base + 2] ?? 0);
          }
        }
      }
    }
    return Float32Array.from(tris);
  }

  // Binary STL check: 80-byte header + uint32 count + 50 * count bytes.
  if (bytes.byteLength >= 84) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const count = view.getUint32(80, true);
    if (84 + count * 50 === bytes.byteLength && count > 0) {
      const out = new Float32Array(count * 9);
      let off = 84;
      for (let t = 0; t < count; t++) {
        off += 12; // skip normal
        for (let v = 0; v < 9; v++) {
          out[t * 9 + v] = view.getFloat32(off, true);
          off += 4;
        }
        off += 2; // attribute byte count
      }
      return out;
    }
  }

  // ASCII STL fallback
  const text = new TextDecoder().decode(bytes);
  const out: number[] = [];
  const re = /vertex\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)\s+([-+]?\d*\.?\d+(?:[eE][-+]?\d+)?)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    out.push(Number(m[1]), Number(m[2]), Number(m[3]));
  }
  return Float32Array.from(out);
}

/**
 * Rasterize any 3D triangle soup (in mm or metres — auto-detects metres if span < 50)
 * onto an N×N MuJoCo heightfield `SimTerrainConfig`. Handles Z-up or Y-up meshes.
 */
export function rasterizeMeshToTerrain(
  positions: Float32Array,
  options: { grid?: number; size_x_mm?: number; size_y_mm?: number; max_height_mm?: number; yUp?: boolean; color?: string; source_name?: string } = {},
): SimTerrainConfig {
  const n = clamp(Math.round(options.grid ?? 64), 16, 128);
  const triCount = Math.floor(positions.length / 9);
  if (triCount === 0) {
    throw new Error("Terrain mesh contains no triangles.");
  }

  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;
  const getPt = (idx: number): [number, number, number] => {
    const x = positions[idx], y = positions[idx + 1], z = positions[idx + 2];
    return options.yUp ? [x, -z, y] : [x, y, z];
  };
  for (let i = 0; i < triCount * 9; i += 3) {
    const [x, y, z] = getPt(i);
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const spanX = Math.max(1e-6, maxX - minX);
  const spanY = Math.max(1e-6, maxY - minY);
  const spanZ = Math.max(1e-6, maxZ - minZ);
  // Auto-scale metres -> mm if raw span looks like metres (e.g., 1..40 m).
  const unitScale = Math.max(spanX, spanY) < 100 ? 1000 : 1;

  const zGrid = new Float32Array(n * n).fill(-Infinity);
  const toCol = (x: number) => ((x - minX) / spanX) * (n - 1);
  const toRow = (y: number) => ((y - minY) / spanY) * (n - 1);

  for (let t = 0; t < triCount; t++) {
    const [x0, y0, z0] = getPt(t * 9);
    const [x1, y1, z1] = getPt(t * 9 + 3);
    const [x2, y2, z2] = getPt(t * 9 + 6);
    const c0 = toCol(x0), r0 = toRow(y0);
    const c1 = toCol(x1), r1 = toRow(y1);
    const c2 = toCol(x2), r2 = toRow(y2);
    const cMin = Math.max(0, Math.floor(Math.min(c0, c1, c2)));
    const cMax = Math.min(n - 1, Math.ceil(Math.max(c0, c1, c2)));
    const rMin = Math.max(0, Math.floor(Math.min(r0, r1, r2)));
    const rMax = Math.min(n - 1, Math.ceil(Math.max(r0, r1, r2)));
    const denom = (r1 - r2) * (c0 - c2) + (c2 - c1) * (r0 - r2);
    if (Math.abs(denom) < 1e-10) continue;

    for (let r = rMin; r <= rMax; r++) {
      for (let c = cMin; c <= cMax; c++) {
        const w0 = ((r1 - r2) * (c - c2) + (c2 - c1) * (r - r2)) / denom;
        const w1 = ((r2 - r0) * (c - c2) + (c0 - c2) * (r - r2)) / denom;
        const w2 = 1 - w0 - w1;
        if (w0 >= -1e-4 && w1 >= -1e-4 && w2 >= -1e-4) {
          const z = w0 * z0 + w1 * z1 + w2 * z2;
          const idx = r * n + c;
          if (z > zGrid[idx]) zGrid[idx] = z;
        }
      }
    }
  }

  // Fill any unhit border pixels with minZ.
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < zGrid.length; i++) {
    if (Number.isFinite(zGrid[i])) {
      if (zGrid[i] < lo) lo = zGrid[i];
      if (zGrid[i] > hi) hi = zGrid[i];
    }
  }
  if (!Number.isFinite(lo)) { lo = minZ; hi = maxZ; }
  const hSpan = Math.max(1e-6, hi - lo);
  const u8 = new Uint8Array(n * n);
  for (let i = 0; i < zGrid.length; i++) {
    const v = Number.isFinite(zGrid[i]) ? zGrid[i] : lo;
    u8[i] = Math.round(clamp((v - lo) / hSpan, 0, 1) * 255);
  }

  return {
    preset: "custom",
    size_x_mm: options.size_x_mm ?? Math.round(clamp(spanX * unitScale, 500, 200_000)),
    size_y_mm: options.size_y_mm ?? Math.round(clamp(spanY * unitScale, 500, 200_000)),
    max_height_mm: options.max_height_mm ?? Math.round(clamp(spanZ * unitScale, 10, 50_000)),
    grid: n,
    friction: [0.9, 0.01, 0.002],
    color: options.color ?? "#b85d3b",
    heights_u8_b64: encodeU8Base64(u8),
    ...(options.source_name ? { source_name: options.source_name } : {}),
  };
}
