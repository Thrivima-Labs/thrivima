/**
 * CAM (the Manufacture tab) as data, shared by the web app, the in-app
 * assistant and the MCP server: the tab's collections (setups, tools,
 * operations, posts), the setup's work coordinate system and stock, the
 * gc-cam job built from them, and the agent tools create_setup,
 * add_cam_operation, generate_toolpaths, simulate and post_gcode.
 *
 * Toolpaths are never stored: they are derived from the part, the setup and
 * the operation, so they follow the model (associativity). An operation
 * remembers the hashes of the geometry and toolpath it was last generated
 * from; a different geometry hash marks it out of date, a different
 * toolpath after regeneration marks it changed.
 */
import type { ChangeInfo, ToolDef, ToolResult } from "./engine";
import { didYouMean, show, type JsonSchema } from "./schema";
import type { BodyView, Document, Op, RegenView, Tab, Vec3 } from "./types";
import { importToolLibrary, renumber, type ImportedTools } from "./toolLibrary";

// ------------------------------------------------------------------ model

export type CamOpKind = "facing" | "contour" | "pocket" | "adaptive" | "drill" | "chamfer" | "parallel" | "waterline";
export type ToolKind = "flat" | "ball" | "bull" | "chamfer" | "drill" | "spot";
export type WcsOrigin = "stock_top_center" | "stock_top_corner" | "stock_bottom_center" | "part_top_center" | "model";

export const CAM_COLLECTIONS = { setups: "setups", tools: "tools", operations: "operations", posts: "posts" } as const;

export interface CamTool {
  name: string;
  number: number;
  kind: ToolKind;
  diameter: number;
  corner_radius?: number;
  tip_angle?: number;
  tip_diameter?: number;
  flutes?: number;
  flute_length?: number;
  overall_length?: number;
  stickout?: number;
  shank_diameter?: number;
  holder_diameter?: number;
  holder_length?: number;
  material?: string;
  vendor?: string;
}

export interface CamSetup {
  name: string;
  order: string;
  /** Like an assembly instance's source: a Component part or an OpenSCAD tab. */
  source: { tab: string; part?: string | null; configuration?: string | null };
  wcs: {
    origin: WcsOrigin;
    /** A planar face whose outward normal is the spindle axis (+Z). */
    z_face?: string | null;
    /** An edge along the WCS X axis. */
    x_edge?: string | null;
    /** Turn the part over (machine the bottom). */
    flip?: boolean;
    /** Rotation about Z, degrees. */
    rotate?: number;
    offset?: Vec3;
  };
  stock: {
    mode: "relative" | "fixed";
    shape?: "box" | "cylinder";
    /** Relative: stock added around the part (x and y each side, top, bottom). */
    offsets?: { side?: number; top?: number; bottom?: number };
    /** Fixed: X, Y, Z size, centred on the part in X and Y, top at part top + offsets.top. */
    size?: Vec3;
  };
  /** Workpiece material, for the feeds and speeds calculator (gc-cam MATERIALS id). */
  material?: string;
  fixtures?: { min: Vec3; max: Vec3; name?: string }[];
  post?: string;
  program?: number;
  work_offset?: number;
  clearance?: number;
  retract?: number;
  /** Simulated last; drives the time estimate and the setup sheet. */
  machine?: { rapid_rate?: number; tool_change_time?: number; max_rpm?: number };
}

/** An operation entry: gc-cam `Operation` fields plus where it sits. */
export interface CamOperation {
  name: string;
  setup: string;
  order: string;
  kind: CamOpKind;
  tool: string;
  suppressed?: boolean;
  rpm?: number;
  feed?: number;
  plunge_feed?: number;
  coolant?: "off" | "flood" | "mist" | "air";
  geometry?: CamSelection[];
  [param: string]: unknown;
  /** Hashes of what the toolpath was last generated (and accepted) from. */
  generated?: { geometry: string; toolpath: string; at: number } | null;
}

export type CamSelection =
  | { type: "silhouette" }
  | { type: "point"; point: [number, number]; z?: number | null }
  | { type: "holes"; diameter?: number | null; tolerance?: number }
  | { type: "loops"; loops: number[][] };

export interface CamPost {
  name: string;
  base: "grbl" | "linuxcnc" | "fanuc" | "haas";
  [override: string]: unknown;
}

export interface CamData {
  setups: Record<string, CamSetup & { id: string }>;
  tools: Record<string, CamTool & { id: string }>;
  operations: Record<string, CamOperation & { id: string }>;
  posts: Record<string, CamPost & { id: string }>;
}

export function camData(collections: Record<string, Record<string, unknown>> | undefined): CamData {
  const c = collections ?? {};
  const withIds = <T>(m: Record<string, unknown> | undefined) =>
    Object.fromEntries(Object.entries(m ?? {}).map(([id, v]) => [id, { ...(v as T), id }])) as Record<string, T & { id: string }>;
  return { setups: withIds<CamSetup>(c.setups), tools: withIds<CamTool>(c.tools), operations: withIds<CamOperation>(c.operations), posts: withIds<CamPost>(c.posts) };
}

const byOrder = <T extends { order: string; id: string }>(a: T, b: T) => (a.order < b.order ? -1 : a.order > b.order ? 1 : a.id.localeCompare(b.id));

export function orderedSetups(d: CamData): (CamSetup & { id: string })[] {
  return Object.values(d.setups).sort(byOrder);
}

export function setupOperations(d: CamData, setup: string): (CamOperation & { id: string })[] {
  return Object.values(d.operations).filter((o) => o.setup === setup).sort(byOrder);
}

export const OP_KINDS: { kind: CamOpKind; label: string; description: string; tools: ToolKind[]; mesh3d?: boolean }[] = [
  { kind: "facing", label: "Facing", description: "Flattens the top of the stock down to the part's top", tools: ["flat", "bull"] },
  { kind: "adaptive", label: "2D adaptive clearing", description: "Clears a pocket or the area around the part with constant tool engagement", tools: ["flat", "bull"] },
  { kind: "pocket", label: "2D pocket", description: "Clears a pocket with offset passes from the centre out", tools: ["flat", "bull"] },
  { kind: "contour", label: "2D contour", description: "Profiles a wall inside or outside, with leads, tabs and finishing passes", tools: ["flat", "bull", "ball"] },
  { kind: "drill", label: "Drill", description: "Spot, drills, pecks or chip-breaks the part's holes", tools: ["drill", "spot", "chamfer", "flat"] },
  { kind: "chamfer", label: "2D chamfer", description: "Breaks an edge with a chamfer mill or spot drill", tools: ["chamfer", "spot"] },
  { kind: "parallel", label: "3D parallel", description: "Finishes curved surfaces with raster passes", tools: ["ball", "bull", "flat"], mesh3d: true },
  { kind: "waterline", label: "3D waterline", description: "Finishes steep walls with constant-height loops", tools: ["ball", "bull", "flat"], mesh3d: true },
];

export const opLabel = (k: string) => OP_KINDS.find((o) => o.kind === k)?.label ?? k;

export const POSTS: { id: CamPost["base"]; name: string; extension: string; description: string }[] = [
  { id: "grbl", name: "GRBL 1.1", extension: "nc", description: "Hobby routers and Shapeoko-class machines: no canned cycles, manual tool changes" },
  { id: "linuxcnc", name: "LinuxCNC", extension: "ngc", description: "LinuxCNC and PathPilot: canned cycles, tool length offsets" },
  { id: "fanuc", name: "Fanuc (ISO)", extension: "nc", description: "Fanuc-style ISO G-code with program and block numbers" },
  { id: "haas", name: "Haas (ISO)", extension: "nc", description: "Haas mills: Fanuc dialect with Haas safety and tool change blocks" },
];

// ------------------------------------------------------------------ frames and stock

export interface Wcs {
  /** In model space. */
  origin: Vec3;
  x: Vec3;
  y: Vec3;
  z: Vec3;
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: Vec3): Vec3 => {
  const l = len(a);
  return l < 1e-12 ? [0, 0, 0] : [a[0] / l, a[1] / l, a[2] / l];
};
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

export interface PartGeometry {
  positions: ArrayLike<number>;
  indices: ArrayLike<number>;
  faces?: { ref: string; type: string; normal?: Vec3 | null; origin?: Vec3 | null }[];
  edges?: { ref: string; points?: ArrayLike<number> }[];
}

export interface PlacedSetup {
  wcs: Wcs;
  /** Part mesh in WCS millimetres. */
  positions: Float32Array;
  indices: Uint32Array;
  stock: { min: Vec3; max: Vec3; shape: "box" | "cylinder" };
  part: { min: Vec3; max: Vec3 };
  /** Why the frame fell back to a default, if it did. */
  note?: string;
}

/** Axes of the setup before translation: Z from the picked face (or flip), X from the picked edge or rotation. */
function axes(s: CamSetup, g: PartGeometry): { x: Vec3; y: Vec3; z: Vec3; note?: string } {
  let note: string | undefined;
  let z: Vec3 = [0, 0, 1];
  if (s.wcs.z_face) {
    const f = g.faces?.find((q) => q.ref === s.wcs.z_face);
    if (f?.normal && f.type === "plane") z = unit(f.normal);
    else note = "The Z face is gone or not flat: using the model's +Z";
  }
  if (s.wcs.flip) z = [-z[0], -z[1], -z[2]];
  let x: Vec3 = Math.abs(z[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  if (s.wcs.x_edge) {
    const e = g.edges?.find((q) => q.ref === s.wcs.x_edge);
    const p = e?.points;
    if (p && p.length >= 6) {
      const d: Vec3 = [p[p.length - 3] - p[0], p[p.length - 2] - p[1], p[p.length - 1] - p[2]];
      const proj = sub(d, z.map((v) => v * dot(d, z)) as Vec3);
      if (len(proj) > 1e-6) x = unit(proj);
    } else note = note ?? "The X edge is gone: using the model's X";
  }
  x = unit(sub(x, z.map((v) => v * dot(x, z)) as Vec3));
  const a = ((s.wcs.rotate ?? 0) * Math.PI) / 180;
  if (a) {
    const y0 = cross(z, x);
    x = unit([x[0] * Math.cos(a) + y0[0] * Math.sin(a), x[1] * Math.cos(a) + y0[1] * Math.sin(a), x[2] * Math.cos(a) + y0[2] * Math.sin(a)]);
  }
  return { x, y: cross(z, x), z, note };
}

/** The setup's WCS, the part in it and the stock, from the part's geometry in model space. */
export function placeSetup(s: CamSetup, g: PartGeometry): PlacedSetup {
  const { x, y, z, note } = axes(s, g);
  const n = Math.floor(g.positions.length / 3);
  const rot = new Float32Array(n * 3);
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i++) {
    const p: Vec3 = [g.positions[3 * i], g.positions[3 * i + 1], g.positions[3 * i + 2]];
    const q: Vec3 = [dot(p, x), dot(p, y), dot(p, z)];
    for (let k = 0; k < 3; k++) {
      rot[3 * i + k] = q[k];
      if (q[k] < min[k]) min[k] = q[k];
      if (q[k] > max[k]) max[k] = q[k];
    }
  }
  if (!n) {
    min.fill(0);
    max.fill(0);
  }
  const shape = s.stock.shape ?? "box";
  let smin: Vec3, smax: Vec3;
  const off = s.stock.offsets ?? {};
  if (s.stock.mode === "fixed" && s.stock.size) {
    const [sx, sy, sz] = s.stock.size;
    const cx = (min[0] + max[0]) / 2, cy = (min[1] + max[1]) / 2;
    const top = max[2] + (off.top ?? 0);
    smin = [cx - sx / 2, cy - sy / 2, top - sz];
    smax = [cx + sx / 2, cy + sy / 2, top];
  } else {
    const side = off.side ?? 2, top = off.top ?? 1, bottom = off.bottom ?? 0;
    smin = [min[0] - side, min[1] - side, min[2] - bottom];
    smax = [max[0] + side, max[1] + side, max[2] + top];
    if (shape === "cylinder") {
      const r = Math.hypot(max[0] - min[0], max[1] - min[1]) / 2 + side;
      const cx = (min[0] + max[0]) / 2, cy = (min[1] + max[1]) / 2;
      smin = [cx - r, cy - r, smin[2]];
      smax = [cx + r, cy + r, smax[2]];
    }
  }
  const o: Vec3 = (() => {
    const cx = (smin[0] + smax[0]) / 2, cy = (smin[1] + smax[1]) / 2;
    switch (s.wcs.origin) {
      case "stock_top_corner": return [smin[0], smin[1], smax[2]];
      case "stock_bottom_center": return [cx, cy, smin[2]];
      case "part_top_center": return [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, max[2]];
      case "model": return [0, 0, 0];
      default: return [cx, cy, smax[2]];
    }
  })();
  const ofs = s.wcs.offset ?? [0, 0, 0];
  const oR: Vec3 = [o[0] + ofs[0], o[1] + ofs[1], o[2] + ofs[2]];
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) rot[3 * i + k] -= oR[k];
  const shift = (v: Vec3): Vec3 => [v[0] - oR[0], v[1] - oR[1], v[2] - oR[2]];
  const origin: Vec3 = [x[0] * oR[0] + y[0] * oR[1] + z[0] * oR[2], x[1] * oR[0] + y[1] * oR[1] + z[1] * oR[2], x[2] * oR[0] + y[2] * oR[1] + z[2] * oR[2]];
  return {
    wcs: { origin, x, y, z },
    positions: rot,
    indices: g.indices instanceof Uint32Array ? g.indices : Uint32Array.from(g.indices),
    stock: { min: shift(smin), max: shift(smax), shape },
    part: { min: shift(min), max: shift(max) },
    note,
  };
}

/** WCS point → model space. */
export function wcsToModel(w: Wcs, p: Vec3): Vec3 {
  return [0, 1, 2].map((k) => w.origin[k] + w.x[k] * p[0] + w.y[k] * p[1] + w.z[k] * p[2]) as Vec3;
}

/** Model point → WCS. */
export function modelToWcs(w: Wcs, p: Vec3): Vec3 {
  const d = sub(p, w.origin);
  return [dot(d, w.x), dot(d, w.y), dot(d, w.z)];
}

/** Column-major 4×4 that places WCS geometry in the model (for drawing toolpaths). */
export function wcsMatrix(w: Wcs): number[] {
  return [w.x[0], w.x[1], w.x[2], 0, w.y[0], w.y[1], w.y[2], 0, w.z[0], w.z[1], w.z[2], 0, w.origin[0], w.origin[1], w.origin[2], 1];
}

// ------------------------------------------------------------------ jobs

/** 32-bit FNV-1a over numbers (rounded to 1 µm) and strings: cheap change detection. */
export function fnv(parts: (ArrayLike<number> | string)[]): string {
  let h = 0x811c9dc5;
  const mix = (v: number) => {
    h ^= v & 0xff;
    h = Math.imul(h, 0x01000193);
    h ^= (v >>> 8) & 0xff;
    h = Math.imul(h, 0x01000193);
    h ^= (v >>> 16) & 0xff;
    h = Math.imul(h, 0x01000193);
    h ^= (v >>> 24) & 0xff;
    h = Math.imul(h, 0x01000193);
  };
  for (const p of parts) {
    if (typeof p === "string") for (let i = 0; i < p.length; i++) mix(p.charCodeAt(i));
    else for (let i = 0; i < p.length; i++) mix(Math.round(p[i] * 1000) | 0);
    mix(0x5f5f5f5f);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** What a toolpath depends on, besides the operation itself: the part in the WCS and the stock. */
export function geometryHash(p: PlacedSetup): string {
  return fnv([p.positions, p.indices, [...p.stock.min, ...p.stock.max]]);
}

/** Hash of one operation's inputs: the placed part, the operation's own fields and its tool. */
export function operationHash(p: PlacedSetup, op: CamOperation, tool: CamTool | undefined): string {
  const { generated: _g, name: _n, order: _o, ...rest } = op;
  return fnv([geometryHash(p), JSON.stringify(rest), JSON.stringify(tool ?? null)]);
}

export interface JobOptions {
  only?: string[];
  sections?: { z: number; loops: number[][] }[];
  /** Tools the document does not have yet (the starter library). */
  library?: Record<string, CamTool>;
}

/** A gc-cam Job for one setup: everything but the mesh, which travels as arrays. */
export function camJob(d: CamData, setupId: string, placed: PlacedSetup, opts: JobOptions = {}): Record<string, unknown> {
  const s = d.setups[setupId];
  const ops = setupOperations(d, setupId);
  const tools: Record<string, CamTool> = {};
  for (const o of ops) {
    const t = d.tools[o.tool] ?? opts.library?.[o.tool];
    if (t) {
      const { id: _id, ...rest } = t as CamTool & { id?: string };
      tools[o.tool] = rest;
    }
  }
  return {
    part: { sections: opts.sections ?? [] },
    stock: placed.stock,
    tools,
    operations: ops.map(({ setup: _s, order: _o, generated: _g, ...o }) => o),
    clearance: s?.clearance ?? 10,
    retract: s?.retract ?? 2,
    machine: { rapid_rate: s?.machine?.rapid_rate ?? 5000, tool_change_time: s?.machine?.tool_change_time ?? 15, max_rpm: s?.machine?.max_rpm ?? 24000 },
    fixtures: (s?.fixtures ?? []).map((f) => ({ min: f.min, max: f.max })),
    ...(opts.only ? { only: opts.only } : {}),
  };
}

/** Heights a job will section the part at: every flat level ± a little, and steps between. */
export function sectionLevels(part: { min: Vec3; max: Vec3 }, flats: number[], step = 0.25): number[] {
  const out = new Set<number>();
  const lo = part.min[2], hi = part.max[2];
  for (let z = hi; z >= lo; z -= step) out.add(Math.round(z * 1e4) / 1e4);
  for (const f of flats) for (const dz of [-0.02, -0.05, 0.02, 0.002]) if (f + dz > lo && f + dz < hi) out.add(Math.round((f + dz) * 1e4) / 1e4);
  return [...out].sort((a, b) => b - a).slice(0, 400);
}

// ------------------------------------------------------------------ results

export interface CamWarning { code: string; message: string; at?: Vec3 | null }
export interface CamMove { kind: "rapid" | "plunge" | "lead_in" | "lead_out" | "cut" | "link" | "drill"; to: Vec3; feed?: number; arc?: { center: [number, number]; cw: boolean }; cycle?: { kind: string; retract: number; clearance: number; peck?: number; dwell?: number } }
export interface CamToolpath { op: string; tool: string; tool_number: number; rpm: number; coolant: string; moves: CamMove[]; warnings: CamWarning[]; stats: { cut_length: number; rapid_length: number; time: number; moves: number; min_z: number; max_z: number }; ms: number }
export interface CamHole { center: [number, number]; diameter: number; top: number; floor: number | null }
export interface CamOutput { toolpaths: CamToolpath[]; holes: CamHole[]; levels: [number, number][]; part_box: { min: Vec3; max: Vec3 }; ms: number; cycle_time?: number; error?: string }
export interface CamDeviation { cells: number; max_excess: number; mean_excess: number; max_gouge: number; out_of_tolerance: number; tolerance: number; wall_max: number; wall_mean: number; wall_samples: number; wall_levels: number[]; cell: number }
export interface CamSimEvent { kind: string; at: Vec3; toolpath: number; step: number; index: number }

/** Toolpath fingerprint for "changed" badges. */
export function toolpathHash(tp: CamToolpath): string {
  return fnv([tp.moves.flatMap((m) => [...m.to, m.arc ? (m.arc.cw ? 2 : 1) : 0]), tp.tool]);
}

export function formatTime(s: number): string {
  if (!isFinite(s) || s <= 0) return "0 s";
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = Math.round(s % 60);
  return h ? `${h} h ${m} min` : m ? `${m} min ${sec} s` : `${sec} s`;
}

// ------------------------------------------------------------------ agent tools

export interface CamKernel {
  library(): Promise<{ tools: Record<string, CamTool>; materials: { id: string; name: string }[] }>;
  feeds(input: { material: string; tool: CamTool; stepover?: number; max_rpm?: number; adaptive?: boolean }): Promise<{ rpm: number; feed: number; plunge_feed: number; stepdown: number; stepover: number; note: string } | { error: string }>;
  generate(job: Record<string, unknown>, positions: Float32Array, indices: Uint32Array): Promise<CamOutput>;
  /** Simulate; returns events, the final comparison with the part and the cycle time. */
  simulate(req: { stock: unknown; toolpaths: CamToolpath[]; tools: Record<string, CamTool>; cell?: number }, positions: Float32Array, indices: Uint32Array, tolerance: number): Promise<{ events: CamSimEvent[]; deviation: CamDeviation | null; total: number }>;
  post(post: Record<string, unknown>, program: Record<string, unknown>): Promise<{ text: string; lines: number; warnings: string[] }>;
}

export interface CamHost {
  doc(): Document;
  apply(op: Op, change: ChangeInfo): Promise<{ ok: true } | { ok: false; error: string }>;
  orderKeyBetween(a: string | null, b: string | null): string;
  newId(prefix: string): string;
  regenTab(tab: string, configuration?: string | null): Promise<RegenView | null>;
  cam?: CamKernel;
  /** The mesh of an OpenSCAD tab's model, where the host can evaluate one. */
  scadMesh?(tab: string): Promise<{ positions: ArrayLike<number>; indices: ArrayLike<number> } | null>;
  /** Exact sections from the server's kernel (Component parts). */
  camSections?(req: { tab: string; part: string; configuration?: string | null; wcs: { origin: Vec3; x: Vec3; z: Vec3 }; levels: number[] }): Promise<{ z: number; loops: number[][] }[]>;
  writeFile?(path: string, bytes: Uint8Array): string;
  readOnlyReason?(): string | null;
}

const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: "object", properties, required, additionalProperties: false });
const str = (description: string): JsonSchema => ({ type: "string", minLength: 1, description });
const num = (description: string): JsonSchema => ({ type: "number", description });

function tabsOf(doc: Document, type: string): Tab[] {
  return Object.values(doc.tabs).filter((t) => t.kind.type === type).sort((a, b) => (a.order < b.order ? -1 : 1));
}

function findCamTab(doc: Document, key: unknown): { tab?: Tab; error?: string } {
  const cams = tabsOf(doc, "cam");
  if (typeof key !== "string" || !key.trim()) {
    if (cams.length === 1) return { tab: cams[0] };
    return { error: cams.length ? `Say which Manufacture tab: ${cams.map((t) => `${t.name} (${t.id})`).join(", ")}.` : "There is no Manufacture tab yet; create_setup makes one." };
  }
  const t = doc.tabs[key] ?? cams.find((c) => c.name.toLowerCase() === key.toLowerCase());
  if (!t || t.kind.type !== "cam") return { error: `No Manufacture tab ${show(key)}. Manufacture tabs: ${cams.map((c) => c.name).join(", ") || "none"}.` };
  return { tab: t };
}

const camOf = (t: Tab) => camData((t.kind as { collections?: Record<string, Record<string, unknown>> }).collections);

function pickSetup(d: CamData, key: unknown): { setup?: CamSetup & { id: string }; error?: string } {
  const list = orderedSetups(d);
  if (typeof key !== "string" || !key.trim()) return list.length === 1 ? { setup: list[0] } : { error: `Say which setup: ${list.map((s) => s.name).join(", ") || "none yet"}.` };
  const s = d.setups[key] ?? list.find((x) => x.name.toLowerCase() === key.toLowerCase());
  if (s) return { setup: s };
  const hint = didYouMean(key, list.map((x) => x.name));
  return { error: `No setup ${show(key)}${hint ? `; did you mean ${show(hint)}?` : ""}.` };
}

/** "6 mm flat", "std-drill-34", a document tool's name or id. */
export function findTool(d: CamData, library: Record<string, CamTool>, key: string): { id: string; tool: CamTool; fromLibrary: boolean } | null {
  if (d.tools[key]) return { id: key, tool: d.tools[key], fromLibrary: false };
  if (library[key]) return { id: key, tool: library[key], fromLibrary: true };
  const k = key.toLowerCase();
  const named = Object.values(d.tools).find((t) => t.name.toLowerCase() === k);
  if (named) return { id: named.id, tool: named, fromLibrary: false };
  const m = /(\d+(?:\.\d+)?)\s*mm\s*(flat|ball|bull|chamfer|drill|spot)?/.exec(k);
  if (m) {
    const dia = Number(m[1]);
    const kind = (m[2] ?? (k.includes("drill") ? "drill" : "flat")) as ToolKind;
    const own = Object.values(d.tools).find((t) => t.kind === kind && Math.abs(t.diameter - dia) < 1e-6);
    if (own) return { id: own.id, tool: own, fromLibrary: false };
    const lib = Object.entries(library).find(([, t]) => t.kind === kind && Math.abs(t.diameter - dia) < 1e-6);
    if (lib) return { id: lib[0], tool: lib[1], fromLibrary: true };
  }
  return null;
}

/** The part's geometry for a setup (Component rebuild or OpenSCAD mesh). */
export async function setupGeometry(host: Pick<CamHost, "regenTab" | "scadMesh" | "doc">, s: CamSetup): Promise<{ geometry?: PartGeometry; body?: BodyView; error?: string }> {
  const src = host.doc().tabs[s.source.tab];
  if (!src) return { error: "The setup's part source tab no longer exists" };
  if (src.kind.type === "scad") {
    const m = await host.scadMesh?.(src.id);
    if (!m) return { error: "OpenSCAD meshes cannot be evaluated here" };
    return { geometry: m };
  }
  if (src.kind.type !== "part_studio") return { error: `${src.name} is not a Component or OpenSCAD tab` };
  const r = await host.regenTab(src.id, s.source.configuration ?? null);
  if (!r) return { error: "This server has no geometry kernel, so Component parts cannot be machined. Use an OpenSCAD tab, or a server with a kernel." };
  const body = (s.source.part ? r.bodies.find((b) => b.id === s.source.part || b.name === s.source.part) : r.bodies[0]);
  if (!body?.mesh) return { error: `Part ${show(s.source.part ?? "")} is not in ${src.name}` };
  return { body, geometry: { positions: body.mesh.positions, indices: body.mesh.indices, faces: body.faces.map((f) => ({ ref: f.ref, type: f.type, normal: f.normal ?? null, origin: f.origin ?? null })), edges: body.edges } };
}

const METAL_MATERIALS = new Set(["aluminium-6061", "aluminium-7075", "steel-1018", "stainless-304", "brass"]);
export function defaultCoolant(material: string | undefined): "flood" | "off" {
  return METAL_MATERIALS.has(material ?? "aluminium-6061") ? "flood" : "off";
}

/** Five tools for agents: set up, add operations, generate, simulate and post. */
export function camTools(host: CamHost): ToolDef[] {
  const commit = async (op: Op, label: string, extra: Record<string, unknown> = {}): Promise<ToolResult> => {
    const r = await host.apply(op, { kind: "other", label });
    return r.ok ? { ok: true, summary: label, ...extra } : { ok: false, error: r.error };
  };
  const entry = (tab: string, collection: string, id: string, value: unknown): Op => ({ op: "set_entry", tab, collection, id, value });
  const lib = async () => (host.cam ? (await host.cam.library()).tools : {});

  interface Prepared { tab: Tab; d: CamData; setup: CamSetup & { id: string }; placed: PlacedSetup; sections: { z: number; loops: number[][] }[]; library: Record<string, CamTool>; body?: BodyView }
  async function prepare(args: Record<string, unknown>): Promise<Prepared | { fail: string }> {
    if (!host.cam) return { fail: "CAM is not available here (no gc-cam kernel)" };
    const { tab, error } = findCamTab(host.doc(), args.tab);
    if (!tab) return { fail: error! };
    const d = camOf(tab);
    const { setup, error: e2 } = pickSetup(d, args.setup);
    if (!setup) return { fail: e2! };
    const g = await setupGeometry(host, setup);
    if (!g.geometry) return { fail: g.error! };
    const placed = placeSetup(setup, g.geometry);
    let sections: { z: number; loops: number[][] }[] = [];
    const src = host.doc().tabs[setup.source.tab];
    if (host.camSections && src?.kind.type === "part_studio") {
      try {
        const analysis = await host.cam.generate({ ...camJob(d, setup.id, placed), operations: [] }, placed.positions, placed.indices);
        sections = await host.camSections({ tab: setup.source.tab, part: setup.source.part ?? "", configuration: setup.source.configuration, wcs: { origin: placed.wcs.origin, x: placed.wcs.x, z: placed.wcs.z }, levels: sectionLevels(placed.part, analysis.levels.map((l) => l[0])) });
      } catch {
        sections = [];
      }
    }
    const library = await lib();
    return { tab, d, setup, placed, sections, library, body: g.body };
  }

  async function generate(args: Record<string, unknown>): Promise<(Prepared & { out: CamOutput }) | { fail: string }> {
    const p = await prepare(args);
    if ("fail" in p) return p;
    const out = await host.cam!.generate(camJob(p.d, p.setup.id, p.placed, { sections: p.sections, library: p.library }), p.placed.positions, p.placed.indices);
    return { ...p, out };
  }

  const toolEntry = (t: CamTool) => ({ name: t.name, number: t.number, kind: t.kind, diameter: t.diameter, corner_radius: t.corner_radius, tip_angle: t.tip_angle, flutes: t.flutes, flute_length: t.flute_length, stickout: t.stickout, holder_diameter: t.holder_diameter, material: t.material });

  const list: ToolDef[] = [
    {
      name: "create_setup",
      description:
        "Start machining a part: adds a Manufacture tab if there is none and a setup with the part, its work coordinate system (origin on the stock top centre by default, Z up from the model or a picked flat face) and the stock (the part's box plus offsets, or a fixed size). Set the workpiece material for feeds and speeds (e.g. aluminium-6061, plywood).",
      parameters: obj({
        tab: str("Manufacture tab id or name; a new one is made when absent and there is none"),
        name: str("Setup name; default \"Setup N\""),
        part_tab: str("Component or OpenSCAD tab with the part"),
        part: str("Part (body) id or name in that Component; the first when absent"),
        material: { type: "string", description: "Workpiece material id", enum: ["aluminium-6061", "aluminium-7075", "steel-1018", "stainless-304", "brass", "plywood", "mdf", "hardwood", "acrylic", "hdpe", "pom"] },
        origin: { type: "string", enum: ["stock_top_center", "stock_top_corner", "stock_bottom_center", "part_top_center", "model"], description: "Where X0 Y0 Z0 is" },
        z_face: str("Ref of a flat face whose outward normal is the tool axis; default: model +Z"),
        x_edge: str("Ref of an edge along the WCS X axis"),
        flip: { type: "boolean", description: "Machine from the other side" },
        rotate: num("Rotation about WCS Z in degrees"),
        stock_shape: { type: "string", enum: ["box", "cylinder"], description: "Stock cross-section shape (default box)" },
        stock_side: num("Stock beyond the part on each side in X and Y, mm (relative stock; default 2)"),
        stock_top: num("Stock above the part, mm (default 1)"),
        stock_bottom: num("Stock below the part, mm (default 0)"),
        stock_size: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3, description: "Fixed stock X, Y, Z size in mm instead of offsets" },
        work_offset: num("Controller work offset G54..G59 as integer 54..59 (default 54)"),
        post: { type: "string", enum: ["grbl", "linuxcnc", "fanuc", "haas"], description: "Default post-processor (default grbl)" },
        program: num("ISO program number Oxxxx (default 1001)"),
        fixtures: { type: "array", items: { type: "object" }, description: "Fixture boxes [{min:[x,y,z], max:[x,y,z], name?}] in WCS mm for collision checks" },
        machine: { type: "object", description: "Machine limits {rapid_rate?, tool_change_time?, max_rpm?}" },
      }, ["part_tab"]),
      mutates: true,
      async run(args) {
        const doc = host.doc();
        const src = doc.tabs[String(args.part_tab)] ?? Object.values(doc.tabs).find((t) => t.name.toLowerCase() === String(args.part_tab).toLowerCase());
        if (!src || (src.kind.type !== "part_studio" && src.kind.type !== "scad")) return { ok: false, error: `No Component or OpenSCAD tab ${show(args.part_tab)}.` };
        const ops: Op[] = [];
        let tab = findCamTab(doc, args.tab).tab;
        if (!tab) {
          if (typeof args.tab === "string" && tabsOf(doc, "cam").length) return { ok: false, error: findCamTab(doc, args.tab).error! };
          const all = Object.values(doc.tabs).sort((a, b) => (a.order < b.order ? -1 : 1));
          const n = tabsOf(doc, "cam").length + 1;
          tab = { id: host.newId("cam"), name: typeof args.tab === "string" ? args.tab : `Manufacture ${n}`, order: host.orderKeyBetween(all.at(-1)?.order ?? null, null), kind: { type: "cam", collections: {} } };
          ops.push({ op: "create_tab", tab });
        }
        const d = camOf(tab);
        const setups = orderedSetups(d);
        const id = host.newId("setup");
        const stockShape = args.stock_shape === "cylinder" ? "cylinder" : "box";
        const workOffset = typeof args.work_offset === "number" && args.work_offset >= 54 && args.work_offset <= 59 ? Math.round(args.work_offset) : 54;
        const setup: CamSetup = {
          name: typeof args.name === "string" ? args.name : `Setup ${setups.length + 1}`,
          order: host.orderKeyBetween(setups.at(-1)?.order ?? null, null),
          source: { tab: src.id, part: typeof args.part === "string" ? args.part : null },
          wcs: {
            origin: (args.origin as WcsOrigin) ?? "stock_top_center",
            z_face: (args.z_face as string) ?? null,
            ...(typeof args.x_edge === "string" ? { x_edge: args.x_edge } : {}),
            flip: !!args.flip,
            ...(typeof args.rotate === "number" ? { rotate: args.rotate } : {}),
          },
          stock: Array.isArray(args.stock_size)
            ? { mode: "fixed", shape: stockShape, size: args.stock_size as Vec3, offsets: { top: Number(args.stock_top ?? 0) } }
            : { mode: "relative", shape: stockShape, offsets: { side: Number(args.stock_side ?? 2), top: Number(args.stock_top ?? 1), bottom: Number(args.stock_bottom ?? 0) } },
          material: typeof args.material === "string" ? args.material : "aluminium-6061",
          ...(Array.isArray(args.fixtures) ? { fixtures: args.fixtures as { min: Vec3; max: Vec3; name?: string }[] } : {}),
          ...(args.machine && typeof args.machine === "object" ? { machine: args.machine as CamSetup["machine"] } : {}),
          post: typeof args.post === "string" ? args.post : "grbl",
          program: typeof args.program === "number" ? Math.max(1, Math.round(args.program)) : 1001,
          work_offset: workOffset,
        };
        const g = await setupGeometry(host, setup);
        if (src.kind.type === "part_studio" && g.body && !setup.source.part) setup.source.part = g.body.id;
        ops.push(entry(tab.id, "setups", id, setup));
        const res = await commit(ops.length === 1 ? ops[0] : { op: "batch", ops }, `Manufacture: added ${setup.name}`, { tab: { id: tab.id, name: tab.name }, setup: { id, name: setup.name } });
        if (!res.ok || !g.geometry) return g.geometry ? res : { ...res, note: g.error };
        const placed = placeSetup(setup, g.geometry);
        return { ...res, stock_mm: { min: placed.stock.min, max: placed.stock.max }, part_mm: placed.part, ...(placed.note ? { note: placed.note } : {}) };
      },
    },
    {
      name: "add_cam_operation",
      description:
        "Add a machining operation to a setup. Kinds: facing, adaptive (2D adaptive clearing of the pocket or area picked by a point), pocket (offset clearing), contour (profile; side outside or inside; lead_radius, tabs, finish_passes), drill (holes picked by diameter; cycle drill, dwell, peck, chip_break), chamfer (chamfer_width, tip_offset), parallel and waterline (3D finishing on the mesh). Geometry: [{type:\"silhouette\"}] for the outer profile, [{type:\"point\",point:[x,y]}] in WCS mm for the pocket or loop nearest that point, [{type:\"holes\",diameter:3.4}] for holes. Feeds and speeds default from the setup's material and the tool. Heights are WCS Z (top of stock is the default top).",
      parameters: obj({
        tab: str("Manufacture tab"),
        setup: str("Setup id or name"),
        kind: { type: "string", enum: OP_KINDS.map((o) => o.kind), description: "Operation kind" },
        tool: str("Tool: a document tool id or name, a starter library id (std-flat-6 …) or a description such as \"6 mm flat\", \"3.4 mm drill\", \"6 mm chamfer\""),
        name: str("Operation name"),
        geometry: { type: "array", items: { type: "object" }, description: "Selections (see description)" },
        params: { type: "object", description: "Other gc-cam operation fields: stepdown, stepover, stock_to_leave, bottom, top, side, climb, lead_radius, tabs {count,width,height}, finish_passes, finish_stepover, ramp_angle, rest, cycle, peck, dwell, spot_diameter, chamfer_width, tip_offset, angle, tolerance, coolant, rpm, feed, plunge_feed" },
      }, ["kind", "tool"]),
      mutates: true,
      async run(args) {
        const { tab, error } = findCamTab(host.doc(), args.tab);
        if (!tab) return { ok: false, error: error! };
        const d = camOf(tab);
        const { setup, error: e2 } = pickSetup(d, args.setup);
        if (!setup) return { ok: false, error: e2! };
        const kind = args.kind as CamOpKind;
        const library = await lib();
        const found = findTool(d, library, String(args.tool));
        if (!found) return { ok: false, error: `No tool ${show(args.tool)}. Document tools: ${Object.values(d.tools).map((t) => t.name).join(", ") || "none"}; starter library: ${Object.entries(library).map(([k, t]) => `${t.name} (${k})`).join(", ")}.` };
        const fits = OP_KINDS.find((o) => o.kind === kind)?.tools ?? [];
        if (!fits.includes(found.tool.kind)) return { ok: false, error: `A ${found.tool.kind} tool cannot do ${opLabel(kind)}; use one of: ${fits.join(", ")}.` };
        const ops: Op[] = [];
        if (found.fromLibrary) ops.push(entry(tab.id, "tools", found.id, toolEntry(found.tool)));
        const params = (args.params ?? {}) as Record<string, unknown>;
        const feeds = host.cam ? await host.cam.feeds({ material: setup.material ?? "aluminium-6061", tool: found.tool, stepover: Number(params.stepover ?? 0) || undefined, max_rpm: setup.machine?.max_rpm, adaptive: kind === "adaptive" }) : null;
        const f = feeds && !("error" in feeds) ? feeds : null;
        const existing = setupOperations(d, setup.id);
        const id = host.newId("op");
        const defaults: Record<string, unknown> = kind === "adaptive" ? { stepdown: f?.stepdown, stepover: f?.stepover } : kind === "pocket" ? { stepdown: f?.stepdown, stepover: found.tool.diameter * 0.45 } : kind === "contour" ? { stepdown: f?.stepdown, lead_radius: Math.min(2, found.tool.diameter * 0.25) } : kind === "parallel" ? { stepover: found.tool.diameter * 0.08 } : {};
        const value: CamOperation = {
          name: typeof args.name === "string" ? args.name : `${opLabel(kind)} ${existing.filter((o) => o.kind === kind).length + 1}`,
          setup: setup.id,
          order: host.orderKeyBetween(existing.at(-1)?.order ?? null, null),
          kind,
          tool: found.id,
          rpm: f?.rpm ?? 10000,
          feed: f?.feed ?? 800,
          plunge_feed: f?.plunge_feed ?? 250,
          coolant: defaultCoolant(setup.material),
          geometry: (args.geometry as CamSelection[] | undefined) ?? (kind === "contour" || kind === "chamfer" ? [{ type: "silhouette" }] : []),
          ...Object.fromEntries(Object.entries(defaults).filter(([, v]) => v != null)),
          ...params,
        };
        ops.push(entry(tab.id, "operations", id, value));
        return commit(ops.length === 1 ? ops[0] : { op: "batch", ops }, `Manufacture: added ${value.name}`, { operation: { id, name: value.name, tool: found.tool.name, rpm: value.rpm, feed: value.feed } });
      },
    },
    {
      name: "generate_toolpaths",
      description: "Generate the toolpaths of a setup's operations and report each one's moves, cut length, time, tool and warnings (gouges, holder collisions, low rapids, tool length, stepdown), plus the program's cycle time.",
      parameters: obj({ tab: str("Manufacture tab"), setup: str("Setup id or name") }),
      async run(args) {
        const g = await generate(args);
        if ("fail" in g) return { ok: false, error: g.fail };
        if (g.out.error) return { ok: false, error: g.out.error };
        const names = new Map(Object.values(g.d.operations).map((o) => [o.id, o.name]));
        return {
          ok: true,
          cycle_time: formatTime(g.out.cycle_time ?? 0),
          exact_sections: g.sections.length,
          holes: g.out.holes.map((h) => ({ center: h.center.map((v) => Math.round(v * 1000) / 1000), diameter: Math.round(h.diameter * 1000) / 1000, through: h.floor == null })),
          operations: g.out.toolpaths.map((t) => ({ id: t.op, name: names.get(t.op), moves: t.moves.length, cut_mm: Math.round(t.stats.cut_length), time: formatTime(t.stats.time), ms: Math.round(t.ms), warnings: t.warnings.map((w) => w.message) })),
        };
      },
    },
    {
      name: "simulate",
      description: "Simulate a setup's toolpaths removing stock, and report collisions (rapids through material, holder hits), gouges and how the final stock compares with the part (material left, gouges and wall error in mm).",
      parameters: obj({ tab: str("Manufacture tab"), setup: str("Setup id or name"), cell: num("Grid cell size in mm (default 0.2)"), tolerance: num("Tolerance for the comparison, mm (default 0.05)") }),
      async run(args) {
        const g = await generate(args);
        if ("fail" in g) return { ok: false, error: g.fail };
        if (g.out.error) return { ok: false, error: g.out.error };
        const tools = (camJob(g.d, g.setup.id, g.placed, { library: g.library }).tools ?? {}) as Record<string, CamTool>;
        const sim = await host.cam!.simulate({ stock: g.placed.stock, toolpaths: g.out.toolpaths, tools, cell: Number(args.cell ?? 0.2) }, g.placed.positions, g.placed.indices, Number(args.tolerance ?? 0.05));
        const names = new Map(Object.values(g.d.operations).map((o) => [o.id, o.name]));
        const r = (v: number) => Math.round(v * 1000) / 1000;
        return {
          ok: true,
          moves: sim.total,
          cycle_time: formatTime(g.out.cycle_time ?? 0),
          events: sim.events.slice(0, 50).map((e) => ({ kind: e.kind, operation: names.get(g.out.toolpaths[e.toolpath]?.op ?? ""), at: e.at.map(r) })),
          deviation: sim.deviation ? { max_excess_mm: r(sim.deviation.max_excess), mean_excess_mm: r(sim.deviation.mean_excess), max_gouge_mm: r(sim.deviation.max_gouge), wall_max_mm: r(sim.deviation.wall_max), wall_mean_mm: r(sim.deviation.wall_mean), cells: sim.deviation.cells, out_of_tolerance: sim.deviation.out_of_tolerance } : null,
        };
      },
    },
    {
      name: "post_gcode",
      description: "Post-process a setup's toolpaths to G-code for a machine (grbl, linuxcnc, fanuc, haas, or a post saved in the tab) and write it to a file, return its full text (full: true or start_line/max_lines), or return its first 40 lines.",
      parameters: obj({
        tab: str("Manufacture tab"),
        setup: str("Setup id or name"),
        post: str("grbl, linuxcnc, fanuc, haas or a saved post's id/name; default: the setup's"),
        units: { type: "string", enum: ["mm", "inch"] },
        path: str("File to write"),
        full: { type: "boolean", description: "Return the full G-code text in `text` (for remote MCP clients without local writeFile)" },
        start_line: num("1-based starting line for paginated G-code retrieval"),
        max_lines: num("Maximum number of lines to return from start_line"),
      }),
      async run(args) {
        const g = await generate(args);
        if ("fail" in g) return { ok: false, error: g.fail };
        if (g.out.error) return { ok: false, error: g.out.error };
        const key = String(args.post ?? g.setup.post ?? "grbl");
        const saved = g.d.posts[key] ?? Object.values(g.d.posts).find((p) => p.name.toLowerCase() === key.toLowerCase());
        const postDef: Record<string, unknown> = saved ? (({ id: _i, name: _n, ...rest }) => rest)(saved) : { base: key };
        if (!saved && !POSTS.some((p) => p.id === key)) return { ok: false, error: `No post ${show(key)}; use ${POSTS.map((p) => p.id).join(", ")}.` };
        const tools = (camJob(g.d, g.setup.id, g.placed, { library: g.library }).tools ?? {}) as Record<string, CamTool>;
        const op_names = Object.fromEntries(Object.values(g.d.operations).map((o) => [o.id, o.name]));
        const program = { name: g.setup.name, number: g.setup.program ?? 1001, units: args.units ?? "mm", work_offset: g.setup.work_offset ?? 54, toolpaths: g.out.toolpaths, tools, op_names, comment: `${g.tab.name} / ${g.setup.name}`, safe_z: g.placed.stock.max[2] + (g.setup.clearance ?? 10) };
        const out = await host.cam!.post(postDef, program);
        const base = saved?.base ?? key;
        if (typeof args.path === "string" && host.writeFile) {
          const path = host.writeFile(args.path, new TextEncoder().encode(out.text));
          return { ok: true, path, lines: out.lines, post: base, warnings: out.warnings };
        }
        const allLines = out.text.split("\n");
        if (args.full === true) {
          return { ok: true, lines: out.lines, post: base, text: out.text, warnings: out.warnings };
        }
        if (typeof args.start_line === "number" || typeof args.max_lines === "number") {
          const start = Math.max(1, Math.floor(Number(args.start_line ?? 1)));
          const count = Math.max(1, Math.floor(Number(args.max_lines ?? 200)));
          const slice = allLines.slice(start - 1, start - 1 + count);
          return { ok: true, lines: out.lines, start_line: start, returned_lines: slice.length, has_more: start - 1 + count < allLines.length, post: base, text: slice.join("\n"), warnings: out.warnings };
        }
        return { ok: true, lines: out.lines, post: base, head: allLines.slice(0, 40).join("\n"), warnings: out.warnings };
      },
    },
  ];

  /** The part's holes as the kernel finds them, grouped by size, with how each group would be made. */
  async function holePlan(p: Prepared): Promise<HolePlan[]> {
    const out = await host.cam!.generate({ ...camJob(p.d, p.setup.id, p.placed, { sections: p.sections, library: p.library }), operations: [] }, p.placed.positions, p.placed.indices);
    return planHoles(out.holes, p.d, p.library, out.part_box?.min?.[2]);
  }

  list.push(
    {
      name: "import_tool_library",
      description: "Add tools to a Manufacture tab from a tool library file's text: an Autodesk Fusion / HSM tool library (JSON, as Fusion's Tool Library exports it) or a CSV with a header row (number, name, type, diameter, flutes, flute length, corner radius, tip angle, stick-out, unit). Sizes become millimetres; tool numbers that clash with the tab's are moved to the next free one; tool types gc-cam does not model are listed as skipped.",
      parameters: obj({ tab: str("Manufacture tab"), content: { type: "string", minLength: 2, description: "The file's text (read an attachment with read_attachment)" } }, ["content"]),
      mutates: true,
      async run(args) {
        const { tab, error } = findCamTab(host.doc(), args.tab);
        if (!tab) return { ok: false, error: `${error!} create_setup makes one.` };
        let imported: ImportedTools;
        try {
          imported = importToolLibrary(String(args.content));
        } catch (e) {
          return { ok: false, error: `Not a tool library this can read: ${e instanceof Error ? e.message : String(e)}` };
        }
        if (!imported.tools.length) return { ok: false, error: "No tools to import.", skipped: imported.skipped };
        const d = camOf(tab);
        const tools = renumber(imported.tools, Object.values(d.tools).map((t) => t.number));
        const ops = tools.map((t) => entry(tab.id, "tools", host.newId("tool"), t));
        return commit(ops.length === 1 ? ops[0] : { op: "batch", ops }, `Manufacture: imported ${tools.length} tools`, { format: imported.format, tools: tools.map((t) => ({ number: t.number, name: t.name, kind: t.kind, diameter: t.diameter })), ...(imported.skipped.length ? { skipped: imported.skipped } : {}) });
      },
    },
    {
      name: "recognize_holes",
      description:
        "Find a setup's holes as the machine sees them (from the spindle axis), grouped by diameter, with how each group would be made: a drill from the tool library within 0.2 mm, a helical bore with an end mill when no drill fits, or nothing when no tool can (add one). Through or blind, depth and centres in WCS mm. Read-only; auto_program uses it.",
      parameters: obj({ tab: str("Manufacture tab"), setup: str("Setup id or name") }),
      async run(args) {
        const p = await prepare(args);
        if ("fail" in p) return { ok: false, error: p.fail };
        const groups = await holePlan(p);
        return { ok: true, summary: groups.length ? `${groups.reduce((n, g) => n + g.count, 0)} hole(s) in ${groups.length} size(s)` : "No holes seen from this side", groups };
      },
    },
    {
      name: "auto_program",
      description:
        "Program a part in one step, for review: facing, 2D adaptive roughing around the part (leaving stock when finishing), a contour finishing pass, then the holes (spot drill, then drills by size so tools change least, helical bores where no drill fits) and an optional edge chamfer, with feeds and speeds from the setup's material. Uses the setup given, or makes one from part_tab. The operations are kept as one undo step, named \"Auto: …\" (running it again replaces them), then generated and simulated: returns the cycle time, every warning, the material left against the part, and floors below the top that may be pockets to clear (add_cam_operation adaptive with a point there).",
      parameters: obj({
        tab: str("Manufacture tab"),
        setup: str("Setup id or name; default the only one, or a new one from part_tab"),
        part_tab: str("Component or OpenSCAD tab, to make a setup when there is none"),
        part: str("Part in that Component"),
        material: { type: "string", description: "Workpiece material id for a new setup", enum: ["aluminium-6061", "aluminium-7075", "steel-1018", "stainless-304", "brass", "plywood", "mdf", "hardwood", "acrylic", "hdpe", "pom"] },
        finish: { type: "boolean", description: "Rough with 0.2 mm left, then a contour finishing pass (default true)" },
        chamfer: num("Break the outer edge with a chamfer this wide, mm (default none)"),
        holes: { type: "boolean", description: "Drill and bore the holes (default true)" },
      }),
      mutates: true,
      async run(args) {
        if (!host.cam) return { ok: false, error: "CAM is not available here (no gc-cam kernel)" };
        let created: ToolResult | null = null;
        const camTab = findCamTab(host.doc(), args.tab).tab;
        const hasSetup = camTab ? orderedSetups(camOf(camTab)).length > 0 : false;
        if (!hasSetup || (typeof args.part_tab === "string" && typeof args.setup !== "string")) {
          if (typeof args.part_tab !== "string") return { ok: false, error: "There is no setup yet: give part_tab (and part) to make one." };
          created = await list.find((t) => t.name === "create_setup")!.run({ tab: args.tab, part_tab: args.part_tab, part: args.part, material: args.material, name: "Auto setup" });
          if (!created.ok) return created;
        }
        const setupKey = created ? (created.setup as { id: string }).id : args.setup;
        const tabKey = created ? (created.tab as { id: string }).id : args.tab;
        const p = await prepare({ tab: tabKey, setup: setupKey });
        if ("fail" in p) return { ok: false, error: p.fail };
        const finish = args.finish !== false;
        const size = [p.placed.part.max[0] - p.placed.part.min[0], p.placed.part.max[1] - p.placed.part.min[1], p.placed.part.max[2] - p.placed.part.min[2]];
        const pick = (key: string) => findTool(p.d, p.library, key);
        const rough = pick(Math.min(size[0], size[1]) > 40 ? "std-flat-10" : "std-flat-6") ?? pick("6 mm flat");
        const finisher = pick("std-flat-6") ?? rough;
        const facer = pick(Math.min(size[0], size[1]) > 30 ? "std-face-25" : "std-flat-10") ?? rough;
        if (!rough || !finisher || !facer) return { ok: false, error: "The tool library has no flat end mills to rough and finish with." };
        const holes = args.holes === false ? [] : await holePlan(p);

        const ops: Op[] = [];
        const added: { id: string; name: string; tool: string }[] = [];
        // Running it again replaces its own operations, not the user's.
        for (const o of setupOperations(p.d, p.setup.id)) if (o.name.startsWith("Auto: ")) ops.push(entry(p.tab.id, "operations", o.id, null));
        const keep = setupOperations(p.d, p.setup.id).filter((o) => !o.name.startsWith("Auto: "));
        let prev = keep.at(-1)?.order ?? null;
        const usedTools = new Set<string>();
        // Library tools come into the document held as short as this part allows (stiffer, quieter); the user's own tools are left as they are.
        const depth = p.placed.stock.max[2] - p.placed.part.min[2];
        const held = (t: CamTool): CamTool => {
          const need = Math.ceil(depth + 6);
          const stickout = t.kind === "drill" ? Math.max(12, need) : Math.max(t.kind === "flat" || t.kind === "bull" || t.kind === "ball" ? (t.flute_length ?? 18) : 18, need);
          return t.stickout != null && t.stickout <= stickout ? t : { ...t, stickout };
        };
        const addOp = async (name: string, kind: CamOpKind, found: { id: string; tool: CamTool; fromLibrary: boolean }, geometry: CamSelection[], params: Record<string, unknown>) => {
          if (found.fromLibrary && !p.d.tools[found.id] && !usedTools.has(found.id)) ops.push(entry(p.tab.id, "tools", found.id, toolEntry(held(found.tool))));
          usedTools.add(found.id);
          const feeds = await host.cam!.feeds({ material: p.setup.material ?? "aluminium-6061", tool: found.tool, stepover: Number(params.stepover ?? 0) || undefined, max_rpm: p.setup.machine?.max_rpm, adaptive: kind === "adaptive" });
          const f = "error" in feeds ? null : feeds;
          const order = host.orderKeyBetween(prev, null);
          prev = order;
          const id = host.newId("op");
          const defaults: Record<string, unknown> = kind === "adaptive" ? { stepdown: f?.stepdown, stepover: f?.stepover } : kind === "contour" ? { stepdown: f?.stepdown, lead_radius: Math.min(2, found.tool.diameter * 0.25) } : {};
          const value: CamOperation = {
            name: `Auto: ${name}`, setup: p.setup.id, order, kind, tool: found.id,
            rpm: f?.rpm ?? 10000, feed: f?.feed ?? 800, plunge_feed: f?.plunge_feed ?? 250, coolant: defaultCoolant(p.setup.material), geometry,
            ...Object.fromEntries(Object.entries(defaults).filter(([, v]) => v != null)),
            ...params,
          };
          ops.push(entry(p.tab.id, "operations", id, value));
          added.push({ id, name: value.name, tool: found.tool.name });
        };

        await addOp("Face", "facing", facer, [], {});
        await addOp("Rough", "adaptive", rough, [], finish ? { stock_to_leave: 0.2 } : {});
        if (finish) await addOp("Finish profile", "contour", finisher, [{ type: "silhouette" }], { side: "outside", finish_passes: 1, finish_stepover: 0.2 });
        const skippedHoles: string[] = [];
        const drillable = holes.filter((h) => h.method === "drill");
        if (drillable.length) {
          const spot = pick("std-spot-6");
          if (spot) await addOp("Spot drill", "drill", spot, [], { spot_diameter: Math.min(3, Math.max(0.5, Math.min(...drillable.map((h) => h.diameter)) * 0.6)) });
        }
        for (const h of [...holes].sort((a, b) => (a.method === b.method ? a.diameter - b.diameter : a.method === "drill" ? -1 : 1))) {
          if (h.method === "drill") {
            const t = pick(h.tool!);
            if (t) await addOp(`Drill ⌀${h.diameter}`, "drill", t, [{ type: "holes", diameter: h.diameter, tolerance: 0.1 }], { cycle: h.depth > 3 * h.diameter || h.through ? "peck" : "drill", peck: Math.max(0.5, Math.round(h.diameter * 10) / 10) });
          } else if (h.method === "bore") {
            const t = pick(h.tool!);
            if (t) await addOp(`Bore ⌀${h.diameter}`, "adaptive", t, h.centers.map((c) => ({ type: "point" as const, point: c })), { stock_to_leave: 0 });
          } else skippedHoles.push(`⌀${h.diameter} × ${h.count}: ${h.reason}`);
        }
        if (typeof args.chamfer === "number" && args.chamfer > 0) {
          const ch = pick("std-chamfer-6");
          if (ch) await addOp(`Chamfer ${args.chamfer} mm`, "chamfer", ch, [{ type: "silhouette" }], { chamfer_width: args.chamfer, tip_offset: 0.3 });
        }
        const saved = await commit(ops.length === 1 ? ops[0] : { op: "batch", ops }, `Manufacture: programmed ${p.setup.name} (${added.length} operations)`);
        if (!saved.ok) return saved;

        // Generate and simulate what was just made: the review.
        const g = await generate({ tab: p.tab.id, setup: p.setup.id });
        if ("fail" in g) return { ...saved, operations: added, note: g.fail };
        const names = new Map(Object.values(g.d.operations).map((o) => [o.id, o.name]));
        const tools = (camJob(g.d, g.setup.id, g.placed, { library: g.library }).tools ?? {}) as Record<string, CamTool>;
        const sim = g.out.error ? null : await host.cam!.simulate({ stock: g.placed.stock, toolpaths: g.out.toolpaths, tools, cell: 0.5 }, g.placed.positions, g.placed.indices, 0.1).catch(() => null);
        const r3 = (v: number) => Math.round(v * 1000) / 1000;
        // An edge break the model does not have is cut "past the model" on purpose: reported apart, not as a gouge.
        const breakOps = new Set(added.filter((a) => a.name.startsWith("Auto: Chamfer")).map((a) => a.id));
        const warnings = g.out.toolpaths.flatMap((t) => t.warnings.filter((w) => !(breakOps.has(t.op) && /past the model/.test(w.message))).map((w) => `${names.get(t.op) ?? t.op}: ${w.message}`));
        const allEvents = sim?.events ?? [];
        const events = allEvents.filter((e) => !(e.kind === "gouge" && breakOps.has(g.out.toolpaths[e.toolpath]?.op ?? "")));
        const breakCuts = allEvents.length - events.length;
        // Upward floors below the top, in the model's frame (only when the setup machines the model's +Z).
        const upright = !g.setup.wcs.flip && !g.setup.wcs.z_face;
        const zs = (g.body?.mesh?.positions ? Array.from({ length: Math.floor(g.body.mesh.positions.length / 3) }, (_, i) => g.body!.mesh!.positions[3 * i + 2]) : []);
        const zTop = zs.length ? Math.max(...zs) : Infinity;
        const zBottom = zs.length ? Math.min(...zs) : -Infinity;
        const floors = upright
          ? (g.body?.faces ?? [])
              .filter((f: BodyView["faces"][number]) => f.type === "plane" && !!f.normal && !!f.origin && f.normal[2] > 0.99)
              .map((f: BodyView["faces"][number]) => ({ ref: f.ref, z: f.origin![2] }))
              .filter((f: { ref: string; z: number }) => f.z < zTop - 0.2 && f.z > zBottom + 0.2)
          : [];
        const left = sim?.deviation && sim.deviation.max_excess > 0.3 ? sim.deviation.max_excess : 0;
        return {
          ok: true,
          summary: `Programmed ${p.setup.name}: ${added.length} operations, cycle ${formatTime(g.out.cycle_time ?? 0)}${warnings.length ? `, ${warnings.length} warning(s)` : ""}${events.length ? `, ${events.length} collision or gouge event(s)` : ""}`,
          tab: { id: p.tab.id, name: p.tab.name },
          setup: { id: p.setup.id, name: p.setup.name },
          operations: added,
          cycle_time: formatTime(g.out.cycle_time ?? 0),
          holes: holes.map((h) => ({ diameter: h.diameter, count: h.count, method: h.method, tool: h.tool ?? null, through: h.through })),
          ...(skippedHoles.length ? { holes_not_programmed: skippedHoles } : {}),
          ...(breakCuts ? { edge_break: `The ${args.chamfer} mm chamfer is not in the model, so the simulator sees it cut past the part at ${breakCuts} point(s): expected for an edge break.` } : {}),
          warnings,
          events: events.slice(0, 20).map((e) => ({ kind: e.kind, operation: names.get(g.out.toolpaths[e.toolpath]?.op ?? ""), at: e.at.map(r3) })),
          deviation: sim?.deviation ? { max_excess_mm: r3(sim.deviation.max_excess), max_gouge_mm: r3(sim.deviation.max_gouge), out_of_tolerance_cells: sim.deviation.out_of_tolerance } : null,
          ...(left || floors.length ? { review: [
            ...(left ? [`Up to ${r3(left)} mm of material is left against the part: pockets or inside corners the roughing did not reach.`] : []),
            ...(floors.length ? [`Floors below the top (model z): ${floors.slice(0, 8).map((f: { ref: string; z: number }) => `${f.ref} at ${r3(f.z)}`).join(", ")}; clear any that are pockets with add_cam_operation kind adaptive and a point inside it.`] : []),
          ] } : {}),
          next: "Review the toolpaths in the Manufacture tab, then post_gcode for the machine.",
        };
      },
    },
  );
  return list;
}

export interface HolePlan {
  diameter: number;
  count: number;
  through: boolean;
  /** Deepest of the group, mm (through holes: the part's height there). */
  depth: number;
  centers: [number, number][];
  method: "drill" | "bore" | "none";
  /** Library or document tool id. */
  tool?: string;
  reason?: string;
}

/** Holes grouped by diameter (0.01 mm), each with a drill within 0.2 mm, else the largest end mill under 80% of it (excluding shallow face mills), else nothing. Pure. */
export function planHoles(holes: readonly CamHole[], d: CamData, library: Record<string, CamTool>, partBottom?: number): HolePlan[] {
  const groups = new Map<number, CamHole[]>();
  for (const h of holes) {
    const k = Math.round(h.diameter * 100) / 100;
    groups.set(k, [...(groups.get(k) ?? []), h]);
  }
  const tools: [string, CamTool][] = [...Object.values(d.tools).map((t) => [t.id, t] as [string, CamTool]), ...Object.entries(library).filter(([id]) => !d.tools[id])];
  const out: HolePlan[] = [];
  for (const [dia, hs] of [...groups.entries()].sort((a, b) => a[0] - b[0])) {
    const through = hs.some((h) => h.floor == null);
    const depth = Math.max(
      0,
      ...hs.map((h) => {
        if (h.floor == null) {
          if (partBottom != null && Number.isFinite(partBottom)) return Math.max(0, h.top - partBottom);
          return h.top - Math.min(...hs.map((x) => x.top)) + h.diameter;
        }
        return Math.max(0, h.top - h.floor);
      }),
    );
    const base = { diameter: dia, count: hs.length, through, depth: Math.round(depth * 100) / 100, centers: hs.map((h) => [Math.round(h.center[0] * 1000) / 1000, Math.round(h.center[1] * 1000) / 1000] as [number, number]) };
    const drill = tools.filter(([, t]) => t.kind === "drill" && Math.abs(t.diameter - dia) <= 0.2).sort((a, b) => Math.abs(a[1].diameter - dia) - Math.abs(b[1].diameter - dia))[0];
    if (drill) {
      out.push({ ...base, method: "drill", tool: drill[0] });
      continue;
    }
    const isFaceMill = (t: CamTool) => t.flute_length != null && t.flute_length > 0 && t.flute_length < t.diameter * 0.5;
    const mills = tools
      .filter(([, t]) => t.kind === "flat" && t.diameter <= dia * 0.8 && !isFaceMill(t))
      .sort((a, b) => {
        const aReaches = (a[1].flute_length ?? a[1].diameter * 3) >= depth ? 1 : 0;
        const bReaches = (b[1].flute_length ?? b[1].diameter * 3) >= depth ? 1 : 0;
        if (aReaches !== bReaches) return bReaches - aReaches;
        return b[1].diameter - a[1].diameter;
      });
    const mill = mills[0];
    if (mill) out.push({ ...base, method: "bore", tool: mill[0] });
    else out.push({ ...base, method: "none", reason: `no drill within 0.2 mm and no end mill under ${Math.round(dia * 80) / 100} mm: add one to the tool library` });
  }
  return out;
}
