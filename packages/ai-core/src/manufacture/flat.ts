/**
 * Flat parts of a document and their cut list.
 *
 * A flat part is something a laser, waterjet or router cuts from sheet: a
 * sheet-metal part's flat pattern (exact lines, arcs and circles from the
 * kernel), or, as a fallback and always with a warning, the outline of a thin
 * plate's largest planar face projected from its mesh. Frame members (the
 * weldment features) are not flat parts; frames.ts lists those.
 *
 * Quantities come from the assemblies: a part placed three times is three
 * pieces. A part no assembly places counts once and is marked.
 */
import type { AssemblyData, M16 } from "../assembly";
import { MATERIALS } from "../materials";
import type { BodyView, PartStudio, RegenView, Vec3 } from "../types";
import { area, asCircle, bboxOf, moveSeg, type FlatSeg, type P2, r1, r3, simplifyLoop } from "./geom";

export interface StudioSource {
  id: string;
  name: string;
  ps: PartStudio;
  /** The studio's rebuild with meshes; null when the server has no kernel. */
  regen: RegenView | null;
}
export interface AssemblySource {
  id: string;
  name: string;
  data: AssemblyData;
  /** Solved poses by instance id (the mates applied); the saved transforms are used where absent. */
  poses?: Record<string, M16>;
}
/** What the manufacturing tools read: the document's Components as rebuilt, and its assemblies. */
export interface ManufactureDoc { name: string; studios: StudioSource[]; assemblies: AssemblySource[] }

export interface FlatLoop { outer: boolean; edges: FlatSeg[] }
export interface FlatBend { id?: string; line: [P2, P2]; direction: string; angle: number; radius: number }

export interface FlatPart {
  /** `<studio id>/<body id>`. */
  key: string;
  studio: string;
  studio_id: string;
  body: string;
  name: string;
  source: "sheet_metal" | "projection";
  material: string | null;
  material_from: "part" | "sheet_rules" | "unspecified";
  thickness: number;
  /** Outer loop first; every loop's coordinates have the flat's bounding-box corner at the origin. */
  loops: FlatLoop[];
  bends: FlatBend[];
  /** Bounding box size, mm. */
  size: P2;
  /** Material area of one piece (outline minus holes), mm². */
  area: number;
  mass_kg?: number;
  /** Grain direction matters (set on the part): nesting may only turn it by 180°. */
  grain?: boolean;
  warnings: string[];
}

export interface Skipped { studio: string; name: string; reason: string }

export interface CutRow {
  item: number;
  name: string;
  parts: string[];
  material: string;
  thickness: number;
  quantity: number;
  /** Bounding size of the flat, long side first, mm. */
  length: number;
  width: number;
  area_mm2: number;
  holes: number;
  bends: number;
  mass_kg?: number;
  source: "sheet_metal" | "projection";
  /** False when no assembly places the part (counted once). */
  placed: boolean;
  notes: string[];
}

export interface CutListOptions {
  /** Only these parts (id or name; "<studio>/<part>" too). */
  parts?: string[];
  /** Only this Component (id or name). */
  studio?: string;
  /** Use thin plates' projected outlines when a body is not sheet metal (default true). */
  projection?: boolean;
  /** Plates up to this thick count as thin (mm, default 12). */
  thin_max?: number;
}

export interface CutListResult {
  rows: CutRow[];
  parts: FlatPart[];
  /** How many of each part (by key). */
  quantities: Record<string, number>;
  totals: { items: number; pieces: number; area_mm2: number; mass_kg?: number };
  warnings: string[];
  skipped: Skipped[];
}

// ------------------------------------------------------------------ names

const FRIENDLY: Record<string, string> = { mild_steel: "Mild steel", aluminium_5052: "Aluminium 5052", stainless_304: "Stainless steel 304" };
const SHEET_DENSITY: Record<string, number> = { mild_steel: 7.85, aluminium_5052: 2.68, stainless_304: 8.0 };

export const friendlyMaterial = (m: string) => FRIENDLY[m] ?? m;

function densityOf(material: string | null, rule: string | undefined, own: number | undefined): number | undefined {
  if (own && own > 0) return own;
  if (material && MATERIALS[material]) return MATERIALS[material];
  if (rule && SHEET_DENSITY[rule]) return SHEET_DENSITY[rule];
  return undefined;
}

type PartProps = { name?: string; material?: string; density?: number; grain?: boolean };
const partProps = (ps: PartStudio, body: string): PartProps => ((ps.collections?.parts ?? {}) as Record<string, PartProps>)[body] ?? {};
export const partName = (ps: PartStudio, b: BodyView) => partProps(ps, b.id).name ?? b.name ?? b.id;

export function matches(want: string[] | undefined, studio: StudioSource, id: string, name: string): boolean {
  if (!want?.length) return true;
  const w = want.map((x) => x.replace(/^body:/, "").toLowerCase());
  return [id, name, `${studio.id}/${id}`, `${studio.name}/${name}`].some((k) => w.includes(k.toLowerCase()));
}

// ------------------------------------------------------------------ sheet metal

function fromSheet(studio: StudioSource, b: BodyView, name: string): FlatPart | null {
  const sheet = b.sheet;
  if (!sheet?.flat?.loops.length) return null;
  const props = partProps(studio.ps, b.id);
  const rule = sheet.rules?.material;
  const material = props.material ?? (rule ? friendlyMaterial(rule) : null);
  const [ox, oy] = sheet.flat.min;
  const loops = sheet.flat.loops
    .map((l): FlatLoop => ({ outer: l.outer, edges: (l.edges?.length ? l.edges : [{ type: "polyline", points: l.points } as FlatSeg]).map((e) => moveSeg(e, 0, -ox, -oy)) }))
    .sort((a, c) => Number(c.outer) - Number(a.outer));
  const dens = densityOf(props.material ?? null, rule, props.density);
  const warnings: string[] = [];
  if (loops.filter((l) => l.outer).length > 1) warnings.push("The flat has more than one outer outline; only the first is nested around, the others are cut where they sit.");
  return {
    key: `${studio.id}/${b.id}`, studio: studio.name, studio_id: studio.id, body: b.id, name,
    source: "sheet_metal", material, material_from: props.material ? "part" : rule ? "sheet_rules" : "unspecified",
    thickness: sheet.thickness, loops, bends: sheet.flat.bends.map((x) => ({ id: x.id, line: [[x.line[0][0] - ox, x.line[0][1] - oy], [x.line[1][0] - ox, x.line[1][1] - oy]], direction: x.direction, angle: x.angle, radius: x.radius })),
    size: [sheet.flat.size[0], sheet.flat.size[1]], area: sheet.flat.area,
    ...(b.volume && dens ? { mass_kg: (b.volume * dens) / 1e6 } : {}),
    ...(props.grain ? { grain: true } : {}), warnings,
  };
}

// ------------------------------------------------------------------ projection of thin plates

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec3): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

function hull(pts: P2[]): P2[] {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cr = (o: P2, a: P2, b: P2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo: P2[] = [], up: P2[] = [];
  for (const q of p) {
    while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop();
    lo.push(q);
  }
  for (const q of [...p].reverse()) {
    while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop();
    up.push(q);
  }
  return [...lo.slice(0, -1), ...up.slice(0, -1)];
}

/** Why a body could not be projected, or the loops of its largest planar face (outer first) and the plate thickness. */
export function projectPlate(b: BodyView, thinMax: number): { loops: P2[][]; thickness: number } | { reason: string } {
  const mesh = b.mesh;
  if (!mesh || mesh.positions.length < 9) return { reason: "no mesh to project (the server has no kernel, or the part is empty)" };
  const face = b.faces.filter((f) => f.type === "plane" && f.normal && (f.area ?? 0) > 0).sort((p, q) => (q.area ?? 0) - (p.area ?? 0))[0];
  if (!face?.normal) return { reason: "no planar face to take an outline from" };
  const n = unit(face.normal as Vec3);
  const helper: Vec3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = unit(cross(n, helper)), v = cross(n, u);
  const pos = mesh.positions, idx = mesh.indices;
  const nv = pos.length / 3;
  let dmin = Infinity, dmax = -Infinity, umin = Infinity, umax = -Infinity, vmin = Infinity, vmax = -Infinity;
  for (let i = 0; i < nv; i++) {
    const p: Vec3 = [pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]];
    const d = dot(n, p), a = dot(u, p), c = dot(v, p);
    dmin = Math.min(dmin, d); dmax = Math.max(dmax, d);
    umin = Math.min(umin, a); umax = Math.max(umax, a);
    vmin = Math.min(vmin, c); vmax = Math.max(vmax, c);
  }
  const thickness = dmax - dmin;
  const inPlane = Math.min(umax - umin, vmax - vmin);
  if (thickness > thinMax) return { reason: `${r1(thickness)} mm thick: not a thin part (limit ${thinMax} mm)` };
  if (thickness * 3 > inPlane) return { reason: `${r1(thickness)} mm thick against ${r1(inPlane)} mm across: a block, not a plate` };
  // The plane of the chosen face; its triangles' boundary edges are the outline and the holes.
  const d0 = face.origin ? dot(n, face.origin as Vec3) : dmax;
  const tol = Math.max(1e-3, thickness * 1e-3);
  const key = (i: number) => `${Math.round(pos[3 * i] * 1e4)},${Math.round(pos[3 * i + 1] * 1e4)},${Math.round(pos[3 * i + 2] * 1e4)}`;
  const at = new Map<string, P2>();
  const edgeCount = new Map<string, { a: string; b: string; n: number }>();
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const tri = [idx[t], idx[t + 1], idx[t + 2]];
    const P = tri.map((i): Vec3 => [pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]]);
    if (P.some((p) => Math.abs(dot(n, p) - d0) > tol)) continue;
    const ks = tri.map(key);
    tri.forEach((_, k) => at.set(ks[k], [dot(u, P[k]), dot(v, P[k])]));
    for (let k = 0; k < 3; k++) {
      const a = ks[k], c = ks[(k + 1) % 3];
      if (a === c) continue;
      const id = a < c ? `${a}|${c}` : `${c}|${a}`;
      const e = edgeCount.get(id);
      if (e) e.n++;
      else edgeCount.set(id, { a, b: c, n: 1 });
    }
  }
  const next = new Map<string, string[]>();
  for (const e of edgeCount.values()) {
    if (e.n !== 1) continue;
    next.set(e.a, [...(next.get(e.a) ?? []), e.b]);
    next.set(e.b, [...(next.get(e.b) ?? []), e.a]);
  }
  const used = new Set<string>();
  const loops: P2[][] = [];
  const ek = (a: string, c: string) => (a < c ? `${a}|${c}` : `${c}|${a}`);
  for (const [start, nbrs] of next) {
    for (const first of nbrs) {
      if (used.has(ek(start, first))) continue;
      const ring = [start];
      let prev = start, cur = first;
      used.add(ek(start, first));
      while (cur !== start) {
        ring.push(cur);
        const step = (next.get(cur) ?? []).find((c) => c !== prev && !used.has(ek(cur, c))) ?? (next.get(cur) ?? []).find((c) => !used.has(ek(cur, c)));
        if (!step) break;
        used.add(ek(cur, step));
        prev = cur;
        cur = step;
      }
      if (cur === start && ring.length >= 3) loops.push(simplifyLoop(ring.map((k) => at.get(k)!)));
    }
  }
  const real = loops.filter((l) => l.length >= 3 && area(l) > 1e-6).sort((p, q) => area(q) - area(p));
  if (!real.length) return { reason: "its largest planar face has no closed outline" };
  return { loops: real, thickness };
}

/** The loops turned about the outer one's tightest-box angle, corner at the origin: a plate comes out square to its edges. */
function squareUp(loops: P2[][]): { loops: P2[][]; angle: number } {
  const h = hull(loops[0]);
  let best = { a: 0, box: Infinity };
  for (let i = 0; i < h.length; i++) {
    const p = h[i], q = h[(i + 1) % h.length];
    const ang = (Math.atan2(q[1] - p[1], q[0] - p[0]) * 180) / Math.PI;
    const t = (-ang * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
    const b = bboxOf(h.map(([x, y]): P2 => [x * c - y * s, x * s + y * c]));
    const box = (b.max[0] - b.min[0]) * (b.max[1] - b.min[1]);
    if (box < best.box - 1e-6) best = { a: -ang, box };
  }
  const t = (best.a * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
  const turned = loops.map((l) => l.map(([x, y]): P2 => [x * c - y * s, x * s + y * c]));
  const b = bboxOf(turned[0]);
  return { loops: turned.map((l) => l.map(([x, y]): P2 => [x - b.min[0], y - b.min[1]])), angle: best.a };
}

function fromProjection(studio: StudioSource, b: BodyView, name: string, thinMax: number): FlatPart | { reason: string } {
  const pr = projectPlate(b, thinMax);
  if ("reason" in pr) return pr;
  const { loops: sq } = squareUp(pr.loops);
  const outerPoly = sq[0];
  const loops: FlatLoop[] = sq.map((pts, i): FlatLoop => {
    const circle = asCircle(pts);
    return { outer: i === 0, edges: circle ? [{ type: "circle", center: [circle.center[0], circle.center[1]], radius: circle.radius }] : [{ type: "polyline", points: [...pts, pts[0]] }] };
  });
  const bb = bboxOf(outerPoly);
  const props = partProps(studio.ps, b.id);
  const dens = densityOf(props.material ?? null, undefined, props.density);
  const net = area(outerPoly) - sq.slice(1).reduce((s, l) => s + area(l), 0);
  return {
    key: `${studio.id}/${b.id}`, studio: studio.name, studio_id: studio.id, body: b.id, name,
    source: "projection", material: props.material ?? null, material_from: props.material ? "part" : "unspecified",
    thickness: pr.thickness, loops, bends: [], size: [bb.max[0] - bb.min[0], bb.max[1] - bb.min[1]], area: net,
    ...(b.volume && dens ? { mass_kg: (b.volume * dens) / 1e6 } : {}),
    ...(props.grain ? { grain: true } : {}),
    warnings: ["Outline projected from the part's largest planar face, not a flat pattern: check it against the part before cutting. Chamfers, countersinks and steps on the other side are not in it."],
  };
}

// ------------------------------------------------------------------ the document

/** How many of each part the assemblies place: key `<studio id>/<body id>` to count. */
export function placedCounts(doc: ManufactureDoc): Map<string, number> {
  const m = new Map<string, number>();
  for (const a of doc.assemblies)
    for (const i of Object.values(a.data.instances)) {
      if (i.suppressed || i.kind !== "part") continue;
      const k = `${i.source.tab}/${i.source.part}`;
      m.set(k, (m.get(k) ?? 0) + 1);
    }
  return m;
}

/** The flat parts of the document and what could not be one. */
export function flatParts(doc: ManufactureDoc, o: CutListOptions = {}): { parts: FlatPart[]; skipped: Skipped[]; warnings: string[] } {
  const parts: FlatPart[] = [];
  const skipped: Skipped[] = [];
  const warnings: string[] = [];
  const studios = doc.studios.filter((s) => !o.studio || s.id === o.studio || s.name.toLowerCase() === o.studio.toLowerCase());
  for (const s of studios) {
    if (!s.regen) {
      warnings.push(`${s.name}: no rebuild (this server has no geometry kernel), so its parts cannot be read.`);
      continue;
    }
    for (const b of s.regen.bodies) {
      const name = partName(s.ps, b);
      if (!matches(o.parts, s, b.id, name)) continue;
      if (s.regen.members?.[b.id]) {
        skipped.push({ studio: s.name, name, reason: "a frame member: listed by frame_cut_list" });
        continue;
      }
      const sheet = fromSheet(s, b, name);
      if (sheet) {
        parts.push(sheet);
        continue;
      }
      if (b.sheet && !b.sheet.flat) {
        skipped.push({ studio: s.name, name, reason: "a sheet-metal part with no flat pattern (see sheet_metal_info for the cause)" });
        continue;
      }
      if (b.kind && b.kind !== "solid") {
        skipped.push({ studio: s.name, name, reason: `a ${b.kind} body` });
        continue;
      }
      if (o.projection === false) {
        skipped.push({ studio: s.name, name, reason: "not sheet metal (projection is off)" });
        continue;
      }
      const p = fromProjection(s, b, name, o.thin_max ?? 12);
      if ("reason" in p) skipped.push({ studio: s.name, name, reason: p.reason });
      else parts.push(p);
    }
  }
  return { parts, skipped, warnings };
}

const holesOf = (p: FlatPart) => p.loops.filter((l) => !l.outer).length;

export function cutList(doc: ManufactureDoc, o: CutListOptions = {}): CutListResult {
  const { parts, skipped, warnings } = flatParts(doc, o);
  const counts = placedCounts(doc);
  const anyAssembly = doc.assemblies.length > 0;
  const quantities: Record<string, number> = {};
  const groups = new Map<string, CutRow>();
  for (const p of parts) {
    const placed = counts.get(p.key);
    const qty = placed ?? 1;
    quantities[p.key] = qty;
    if (qty === 0) continue;
    const length = r1(Math.max(p.size[0], p.size[1])), width = r1(Math.min(p.size[0], p.size[1]));
    const material = p.material ?? "unspecified";
    const key = JSON.stringify([material, r3(p.thickness), length, width, Math.round(p.area), holesOf(p), p.bends.length, p.source]);
    const notes = [...p.warnings];
    if (p.material_from === "sheet_rules") notes.push("Material taken from the sheet-metal rules.");
    if (p.material_from === "unspecified") notes.push("No material set on the part (set_part).");
    if (anyAssembly && placed == null) notes.push("Not placed in any assembly: counted once.");
    const row = groups.get(key) ?? {
      item: 0, name: p.name, parts: [], material, thickness: r3(p.thickness), quantity: 0, length, width, area_mm2: Math.round(p.area * 10) / 10,
      holes: holesOf(p), bends: p.bends.length, ...(p.mass_kg != null ? { mass_kg: Math.round(p.mass_kg * 1e5) / 1e5 } : {}), source: p.source, placed: placed != null || !anyAssembly, notes: [],
    };
    row.quantity += qty;
    if (!row.parts.includes(p.name)) row.parts.push(p.name);
    for (const n of notes) if (!row.notes.includes(n)) row.notes.push(n);
    if (placed == null && anyAssembly) row.placed = false;
    groups.set(key, row);
  }
  const rows = [...groups.values()]
    .sort((a, b) => a.material.localeCompare(b.material) || a.thickness - b.thickness || b.length * b.width - a.length * a.width || a.name.localeCompare(b.name))
    .map((r, i) => ({ ...r, item: i + 1, name: r.parts.join(" / ") }));
  const mass = rows.some((r) => r.mass_kg != null) ? Math.round(rows.reduce((s, r) => s + (r.mass_kg ?? 0) * r.quantity, 0) * 1e5) / 1e5 : undefined;
  for (const r of rows) if (r.source === "projection") warnings.push(`${r.name}: outline projected from a thin part's planar face, not a flat pattern.`);
  if (!parts.length) warnings.push("No flat parts found: add a sheet-metal part (add_sheet_metal) or a thin plate.");
  return {
    rows, parts, quantities,
    totals: { items: rows.length, pieces: rows.reduce((s, r) => s + r.quantity, 0), area_mm2: Math.round(rows.reduce((s, r) => s + r.area_mm2 * r.quantity, 0)), ...(mass != null ? { mass_kg: mass } : {}) },
    warnings, skipped,
  };
}

