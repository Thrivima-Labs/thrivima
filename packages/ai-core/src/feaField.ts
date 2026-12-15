/**
 * FEA fields as the viewport and the headless capture draw them: base64 f32
 * arrays from the server (gc_features regen/fea.rs), a colour map with a
 * numeric legend, a probe for the value under the cursor, and the deformed
 * shape for animation. Plain typed arrays throughout: an animation frame is
 * one pass over Float32Arrays, never JSON.
 */

import { plain } from "./verdict";

/** The safety-factor field is capped here on the server (gc-fea SF_FIELD_CAP): "≥ 10" at the top of its legend. */
export const SF_FIELD_CAP = 10;

/** The fields the server sends, by channel name. */
export const FEA_FIELDS = ["von_mises", "displacement", "safety_factor", "layer_stress"] as const;
export type FeaFieldName = (typeof FEA_FIELDS)[number];

export const FEA_FIELD_INFO: Record<FeaFieldName, { label: string; units: string; reversed: boolean; help: string }> = {
  von_mises: { label: "von Mises stress", units: "MPa", reversed: false, help: "Equivalent stress in the printed material" },
  displacement: { label: "Displacement", units: "mm", reversed: false, help: "How far each point moves under the load" },
  safety_factor: { label: "Safety factor", units: "", reversed: true, help: "Strength ÷ stress in the layer frame; below 1 it fails (red is low; 10 and above shown as 10)" },
  layer_stress: { label: "Stress across layers", units: "MPa", reversed: false, help: "Tension (positive) or compression pulling the layers apart or together" },
};

export function decodeF32(b64: string): Float32Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Float32Array(bytes.buffer, 0, bytes.length >> 2);
}

export function decodeU32(b64: string): Uint32Array {
  const f = decodeF32(b64);
  return new Uint32Array(f.buffer, f.byteOffset, f.length);
}

export interface FeaLegend {
  field: string;
  label: string;
  units: string;
  min: number;
  max: number;
  ticks: number[];
  reversed: boolean;
}

/** min and max are the field's own extremes (exactly: the legend never rounds the range). */
export function legendOf(field: FeaFieldName, values: ArrayLike<number>): FeaLegend {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (!Number.isFinite(v)) throw new Error(`the ${field} field has a non-finite value at vertex ${i}`);
    if (v < min) min = v;
    if (v > max) max = v;
  }
  if (!Number.isFinite(min)) min = max = 0;
  const info = FEA_FIELD_INFO[field];
  const ticks = [0, 1, 2, 3, 4].map((k) => min + ((max - min) * k) / 4);
  return { field, label: info.label, units: info.units, min, max, ticks, reversed: info.reversed };
}

/** Rainbow stops, low → high: blue, cyan, green, yellow, red. */
const STOPS: [number, number, number][] = [
  [0.19, 0.27, 0.82],
  [0.1, 0.7, 0.9],
  [0.2, 0.78, 0.35],
  [0.98, 0.84, 0.15],
  [0.86, 0.15, 0.13],
];

/**
 * The colour-blind-safe ramp (viridis stops, dark violet to yellow): it rises
 * in lightness end to end, so it reads the same with any colour vision and in
 * greyscale. The rainbow does not: its cyan and yellow are equally light.
 */
const CVD_STOPS: [number, number, number][] = [
  [0.267, 0.005, 0.329],
  [0.229, 0.322, 0.546],
  [0.128, 0.567, 0.551],
  [0.369, 0.789, 0.383],
  [0.993, 0.906, 0.144],
];
export type FeaRamp = "rainbow" | "cvd";

/** Colour for t in [0, 1] (clamped). */
export function rainbow(t: number, ramp: FeaRamp = "rainbow"): [number, number, number] {
  const stops = ramp === "cvd" ? CVD_STOPS : STOPS;
  const x = Math.min(1, Math.max(0, Number.isFinite(t) ? t : 0)) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(x));
  const f = x - i;
  const a = stops[i], b = stops[i + 1];
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
}

/** Where a value sits on the legend, 0 (bottom colour) … 1 (top colour). */
export function legendT(v: number, l: Pick<FeaLegend, "min" | "max" | "reversed">): number {
  const span = l.max - l.min;
  const t = span > 0 ? (v - l.min) / span : 0.5;
  return l.reversed ? 1 - t : t;
}

/** RGB (0…1) per vertex. */
export function colorize(values: ArrayLike<number>, l: Pick<FeaLegend, "min" | "max" | "reversed">, out?: Float32Array, ramp: FeaRamp = "rainbow"): Float32Array {
  const c = out && out.length === values.length * 3 ? out : new Float32Array(values.length * 3);
  for (let i = 0; i < values.length; i++) {
    const [r, g, b] = rainbow(legendT(values[i], l), ramp);
    c[i * 3] = r;
    c[i * 3 + 1] = g;
    c[i * 3 + 2] = b;
  }
  return c;
}

/** The value at a point of triangle `tri` with barycentric weights `w` (what the cursor reads). */
export function probe(values: ArrayLike<number>, indices: ArrayLike<number>, tri: number, w: readonly [number, number, number]): number {
  const a = indices[tri * 3], b = indices[tri * 3 + 1], c = indices[tri * 3 + 2];
  return w[0] * values[a] + w[1] * values[b] + w[2] * values[c];
}

/** Barycentric weights of point p in triangle (a, b, c) (p assumed on its plane). */
export function barycentric(p: readonly number[], a: readonly number[], b: readonly number[], c: readonly number[]): [number, number, number] {
  const v0 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const v1 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const v2 = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
  const d00 = v0[0] * v0[0] + v0[1] * v0[1] + v0[2] * v0[2];
  const d01 = v0[0] * v1[0] + v0[1] * v1[1] + v0[2] * v1[2];
  const d11 = v1[0] * v1[0] + v1[1] * v1[1] + v1[2] * v1[2];
  const d20 = v2[0] * v0[0] + v2[1] * v0[1] + v2[2] * v0[2];
  const d21 = v2[0] * v1[0] + v2[1] * v1[1] + v2[2] * v1[2];
  const den = d00 * d11 - d01 * d01;
  if (!(Math.abs(den) > 0)) return [1, 0, 0];
  const v = (d11 * d20 - d01 * d21) / den;
  const w = (d00 * d21 - d01 * d20) / den;
  return [1 - v - w, v, w];
}

/** Scale that shows the largest displacement as 10 % of the bounding-box diagonal. */
export function defaultDeformScale(bboxDiagonal: number, maxDisplacement: number): number {
  return maxDisplacement > 0 && Number.isFinite(maxDisplacement) ? (0.1 * bboxDiagonal) / maxDisplacement : 1;
}

/** Positions at animation time t: base + t · scale · u (t = 0 undeformed, t = 1 fully deformed). */
export function deformedPositions(base: ArrayLike<number>, disp: ArrayLike<number>, scale: number, t: number, out?: Float32Array): Float32Array {
  const o = out && out.length === base.length ? out : new Float32Array(base.length);
  const k = scale * t;
  for (let i = 0; i < base.length; i++) o[i] = base[i] + k * disp[i];
  return o;
}

/** The 0 → 1 → 0 sweep: phase in [0, 1) of one cycle to t. */
export function sweep(phase: number): number {
  const p = phase - Math.floor(phase);
  return 1 - Math.abs(2 * p - 1);
}

/** A legend value as people read it: 3 significant figures, units, "≥ 10" for the capped safety factor; never scientific notation. */
export function formatFieldValue(v: number, units: string, field?: FeaFieldName): string {
  if (field === "safety_factor" && v >= SF_FIELD_CAP) return `≥ ${SF_FIELD_CAP}`;
  const s = plain(v);
  return units && s !== "—" ? `${s} ${units}` : s;
}

/** Bounding-box diagonal of xyz positions. */
export function bboxDiagonal(p: ArrayLike<number>): number {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i + 2 < p.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      if (p[i + k] < lo[k]) lo[k] = p[i + k];
      if (p[i + k] > hi[k]) hi[k] = p[i + k];
    }
  }
  return Number.isFinite(lo[0]) ? Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) : 0;
}

/** The decoded field the server sent. */
export interface FeaFieldData {
  hash: string;
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  /** [face ref, start, count] into indices. */
  faces: [string, number, number][];
  channels: Record<FeaFieldName, Float32Array>;
  displacement: Float32Array;
  legends: Record<FeaFieldName, FeaLegend>;
  deform: { bbox_diagonal_mm: number; max_displacement_mm: number; default_scale: number };
  bytes?: Record<string, unknown>;
}

/** Decode a `field` block of a run reply (it must carry arrays, not `unchanged`). */
export function decodeField(f: Record<string, unknown>): FeaFieldData {
  if (f.unchanged) throw new Error("this field reply has no arrays (the client already holds them)");
  const ch = f.channels as Record<string, string>;
  const channels = Object.fromEntries(FEA_FIELDS.map((k) => [k, decodeF32(ch[k])])) as Record<FeaFieldName, Float32Array>;
  return {
    hash: String(f.hash),
    positions: decodeF32(f.positions as string),
    normals: decodeF32(f.normals as string),
    indices: decodeU32(f.indices as string),
    faces: (f.faces ?? []) as [string, number, number][],
    channels,
    displacement: decodeF32(ch.displacement_vector),
    legends: Object.fromEntries(FEA_FIELDS.map((k) => [k, legendOf(k, channels[k])])) as Record<FeaFieldName, FeaLegend>,
    deform: f.deform as FeaFieldData["deform"],
    bytes: f.bytes as Record<string, unknown> | undefined,
  };
}
