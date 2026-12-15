/**
 * The 3D-print check: does each selected body fit the printer's bed, which
 * way up should it print, how much of it overhangs, and what will it weigh.
 *
 * Orientations tried: the six directions of the part's own axes, and each big
 * planar face lying on the bed. For each, the part's footprint is turned about
 * the vertical (every 15°) to see whether it fits the bed; the overhang is the
 * area of faces that lean outward and down past the limit angle (45° as the
 * DFM fdm pack has it) and do not rest on the bed. The suggested orientation is
 * the fitting one with the least overhang, then the lowest. Meshes are the
 * kernel's tessellation, so areas are the mesh's, a fraction of a percent off.
 *
 * Mass: the shell (perimeters × nozzle, at most the whole volume) is solid, the
 * rest is the infill fraction of the volume, times the filament's density. An
 * estimate: it ignores top and bottom layers and supports.
 */
import { MATERIALS } from "../materials";
import type { BodyView, Vec3 } from "../types";
import { matches, partName, type ManufactureDoc } from "./flat";
import type { P2 } from "./geom";
import { r1, r3 } from "./geom";

export interface PrinterPreset { id: string; name: string; bed: Vec3; nozzle: number }

export const PRINTERS: readonly PrinterPreset[] = [
  { id: "mk4", name: "Prusa MK4", bed: [250, 210, 220], nozzle: 0.4 },
  { id: "mini", name: "Prusa MINI+", bed: [180, 180, 180], nozzle: 0.4 },
  { id: "bambu", name: "Bambu Lab X1 / P1", bed: [256, 256, 256], nozzle: 0.4 },
  { id: "ender3", name: "Creality Ender-3", bed: [220, 220, 250], nozzle: 0.4 },
  { id: "voron350", name: "Voron 2.4 350", bed: [350, 350, 330], nozzle: 0.4 },
  { id: "ultimaker_s5", name: "Ultimaker S5", bed: [330, 240, 300], nozzle: 0.4 },
];

/** Filament densities, g/cm³ (the document's materials where it has them). */
export const FILAMENTS: Readonly<Record<string, number>> = { PLA: MATERIALS.PLA, PETG: MATERIALS.PETG, ABS: MATERIALS.ABS, ASA: 1.07, Nylon: 1.01, PC: MATERIALS.Polycarbonate, TPU: 1.21 };

export interface PrintOptions {
  /** A preset id (PRINTERS). */
  printer?: string;
  /** Bed size X, Y, Z in mm; overrides the preset. */
  bed?: [number, number, number];
  /** Nozzle diameter, mm; overrides the preset. */
  nozzle?: number;
  /** Infill, percent of the inside volume (default 20). */
  infill?: number;
  /** Perimeters (default 2). */
  perimeters?: number;
  /** A filament from FILAMENTS (default PLA, or the part's own material when it is one). */
  material?: string;
  /** Overhang limit from vertical, degrees (default 45). */
  overhang_angle?: number;
  /** A part is flagged when more than this percent of its surface overhangs (default 5). */
  max_overhang_pct?: number;
  /** Clear border on the bed, mm (default 0). */
  bed_margin?: number;
  parts?: string[];
  studio?: string;
}

export interface Orientation {
  label: string;
  /** The part's own direction that points up when printing, a unit vector. */
  up: Vec3;
  /** Turn about the vertical after standing it up, degrees counter-clockwise, for the footprint that fits (the part's rotated bounding box sits on the bed with its x along the bed's X). */
  rotate_z: number;
  /** Extent on the bed (x, y) and the height, mm. */
  size: Vec3;
  fits: boolean;
  /** Mm by which it overflows the bed, per axis (zeros when it fits). */
  overflow: Vec3;
  overhang_area: number;
  overhang_pct: number;
  /** Face area on the bed, mm². */
  bed_contact: number;
}

export interface PartPrint {
  id: string;
  name: string;
  studio: string;
  volume_mm3: number;
  area_mm2: number;
  /** Size in the part's own frame. */
  size: Vec3;
  fits: boolean;
  orientation: Orientation;
  alternatives: Orientation[];
  mass_g: number;
  filament_m: number;
  material: string;
  flags: string[];
}

export interface PrintResult {
  printer: { name: string; bed: Vec3; nozzle: number };
  settings: { infill: number; perimeters: number; material: string; density: number; overhang_angle: number; max_overhang_pct: number; bed_margin: number };
  parts: PartPrint[];
  totals: { parts: number; fit: number; flagged: number; mass_g: number };
  skipped: { studio: string; name: string; reason: string }[];
  warnings: string[];
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec3): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

interface Mesh { pos: ArrayLike<number>; idx: ArrayLike<number> }

/** Mesh volume (divergence theorem), mm³; positive for outward-wound shells. */
export function meshVolume(m: Mesh): number {
  let v = 0;
  for (let t = 0; t + 2 < m.idx.length; t += 3) {
    const a = m.idx[t] * 3, b = m.idx[t + 1] * 3, c = m.idx[t + 2] * 3;
    const p: Vec3 = [m.pos[a], m.pos[a + 1], m.pos[a + 2]], q: Vec3 = [m.pos[b], m.pos[b + 1], m.pos[b + 2]], r: Vec3 = [m.pos[c], m.pos[c + 1], m.pos[c + 2]];
    v += dot(p, cross(q, r)) / 6;
  }
  return Math.abs(v);
}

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

/** The candidate "up" directions: the part's axes and its big planar faces lying down. */
function candidates(b: BodyView): { up: Vec3; label: string }[] {
  const out: { up: Vec3; label: string }[] = [
    { up: [0, 0, 1], label: "as modelled (+Z up)" }, { up: [0, 0, -1], label: "upside down (−Z up)" },
    { up: [1, 0, 0], label: "on its −X side" }, { up: [-1, 0, 0], label: "on its +X side" },
    { up: [0, 1, 0], label: "on its −Y side" }, { up: [0, -1, 0], label: "on its +Y side" },
  ];
  const total = b.faces.reduce((s, f) => s + (f.type === "plane" ? f.area ?? 0 : 0), 0) || 1;
  const planes = b.faces.filter((f) => f.type === "plane" && f.normal && (f.area ?? 0) >= total * 0.04).sort((p, q) => (q.area ?? 0) - (p.area ?? 0)).slice(0, 8);
  for (const f of planes) {
    // The face goes on the bed: its outward normal points down, so up is the opposite.
    const up = unit([-(f.normal as Vec3)[0], -(f.normal as Vec3)[1], -(f.normal as Vec3)[2]]);
    if (!out.some((c) => dot(c.up, up) > 0.9999)) out.push({ up, label: `flat on face ${f.ref}` });
  }
  return out;
}

const basisFor = (up: Vec3): [Vec3, Vec3] => {
  const h: Vec3 = Math.abs(up[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const a = unit(cross(up, h));
  return [a, cross(up, a)];
};

function evaluate(m: Mesh, up: Vec3, label: string, bed: Vec3, margin: number, sinLimit: number): Orientation {
  const [a, c] = basisFor(up);
  const nv = m.pos.length / 3;
  let hmin = Infinity, hmax = -Infinity;
  const h = new Float64Array(nv);
  const pts: P2[] = [];
  for (let i = 0; i < nv; i++) {
    const p: Vec3 = [m.pos[3 * i], m.pos[3 * i + 1], m.pos[3 * i + 2]];
    h[i] = dot(p, up);
    if (h[i] < hmin) hmin = h[i];
    if (h[i] > hmax) hmax = h[i];
    pts.push([dot(p, a), dot(p, c)]);
  }
  const H = hull(pts);
  // The footprint turned about the vertical: the angle with the smallest overflow of the bed (either way round).
  const bx = bed[0] - 2 * margin, by = bed[1] - 2 * margin;
  let best = { rot: 0, w: Infinity, d: Infinity, over: Infinity };
  // Every 5°, and the angles of the hull's own edges (where a footprint is tightest); a long bar fits a bed's diagonal at an angle in between.
  const angles = new Set<number>();
  for (let deg = 0; deg < 180; deg += 5) angles.add(deg);
  for (let i = 0; i < H.length; i++) {
    const p = H[i], q = H[(i + 1) % H.length];
    angles.add(Math.round((((Math.atan2(q[1] - p[1], q[0] - p[0]) * 180) / Math.PI + 180) % 180) * 100) / 100);
  }
  for (const deg of angles) {
    const t = (-deg * Math.PI) / 180, cs = Math.cos(t), sn = Math.sin(t);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const [x, y] of H) {
      const u = x * cs - y * sn, v = x * sn + y * cs;
      if (u < x0) x0 = u;
      if (u > x1) x1 = u;
      if (v < y0) y0 = v;
      if (v > y1) y1 = v;
    }
    const w = x1 - x0, d = y1 - y0;
    for (const [ww, dd, rot] of [[w, d, deg], [d, w, deg + 90]] as [number, number, number][]) {
      const over = Math.max(0, ww - bx) + Math.max(0, dd - by);
      if (over < best.over - 1e-9 || (Math.abs(over - best.over) <= 1e-9 && ww * dd < best.w * best.d - 1e-9)) best = { rot: rot % 180, w: ww, d: dd, over };
    }
  }
  const height = hmax - hmin;
  const overflow: Vec3 = [Math.max(0, best.w - bx), Math.max(0, best.d - by), Math.max(0, height - (bed[2] - 0))];
  let over = 0, contact = 0, surface = 0;
  for (let t = 0; t + 2 < m.idx.length; t += 3) {
    const i0 = m.idx[t], i1 = m.idx[t + 1], i2 = m.idx[t + 2];
    const p: Vec3 = [m.pos[3 * i0], m.pos[3 * i0 + 1], m.pos[3 * i0 + 2]], q: Vec3 = [m.pos[3 * i1], m.pos[3 * i1 + 1], m.pos[3 * i1 + 2]], r: Vec3 = [m.pos[3 * i2], m.pos[3 * i2 + 1], m.pos[3 * i2 + 2]];
    const nrm = cross([q[0] - p[0], q[1] - p[1], q[2] - p[2]], [r[0] - p[0], r[1] - p[1], r[2] - p[2]]);
    const area = Math.hypot(nrm[0], nrm[1], nrm[2]) / 2;
    if (area < 1e-12) continue;
    surface += area;
    const nz = dot(nrm, up) / (2 * area);
    const low = Math.max(h[i0], h[i1], h[i2]) - hmin;
    if (low <= 0.05 && nz < -0.99) {
      contact += area;
      continue;
    }
    if (-nz > sinLimit) over += area;
  }
  return {
    label, up, rotate_z: best.rot, size: [r1(best.w), r1(best.d), r1(height)], fits: overflow[0] <= 1e-6 && overflow[1] <= 1e-6 && overflow[2] <= 1e-6,
    overflow: [r1(overflow[0]), r1(overflow[1]), r1(overflow[2])], overhang_area: Math.round(over), overhang_pct: surface ? r1((over / surface) * 100) : 0, bed_contact: Math.round(contact),
  };
}

/** Least overhang first (differences under 0.5 percentage points are a tie), then the lowest print. */
export function orientationOrder(a: Orientation, b: Orientation): number {
  if (a.fits !== b.fits) return a.fits ? -1 : 1;
  if (!a.fits) {
    const oa = a.overflow[0] + a.overflow[1] + a.overflow[2], ob = b.overflow[0] + b.overflow[1] + b.overflow[2];
    if (Math.abs(oa - ob) > 1e-6) return oa - ob;
  }
  if (Math.abs(a.overhang_pct - b.overhang_pct) > 0.5) return a.overhang_pct - b.overhang_pct;
  return a.size[2] - b.size[2] || b.bed_contact - a.bed_contact;
}

/** Orientations of one mesh, best first. */
export function chooseOrientation(b: BodyView, bed: Vec3, o: { margin?: number; angle?: number } = {}): Orientation[] {
  const mesh = b.mesh;
  if (!mesh) return [];
  const m: Mesh = { pos: mesh.positions, idx: mesh.indices };
  const sinLimit = Math.sin(((o.angle ?? 45) * Math.PI) / 180);
  return candidates(b).map((c) => evaluate(m, c.up, c.label, bed, o.margin ?? 0, sinLimit)).sort(orientationOrder);
}

export function printMass(volume: number, area: number, density: number, o: { infill: number; shell: number; filament?: number }) {
  const shell = Math.min(volume, area * o.shell);
  const solid = shell + (volume - shell) * (o.infill / 100);
  const mass_g = (solid * density) / 1000;
  const d = o.filament ?? 1.75;
  const filament_m = mass_g / density / (Math.PI * (d / 2) ** 2 / 1000) / 1000;
  return { mass_g, filament_m };
}

export function printCheck(doc: ManufactureDoc, o: PrintOptions = {}): PrintResult {
  const preset = PRINTERS.find((p) => p.id === o.printer) ?? PRINTERS[0];
  const bed = o.bed ?? preset.bed, nozzle = o.nozzle ?? preset.nozzle;
  const infill = o.infill ?? 20, perimeters = o.perimeters ?? 2;
  const angle = o.overhang_angle ?? 45, maxPct = o.max_overhang_pct ?? 5, margin = o.bed_margin ?? 0;
  const defMaterial = o.material ?? "PLA";
  const warnings: string[] = [];
  if (o.printer && !PRINTERS.some((p) => p.id === o.printer)) warnings.push(`Unknown printer ${JSON.stringify(o.printer)}: used ${preset.name}.`);
  const parts: PartPrint[] = [];
  const skipped: PrintResult["skipped"] = [];
  for (const s of doc.studios.filter((x) => !o.studio || x.id === o.studio || x.name.toLowerCase() === o.studio.toLowerCase())) {
    if (!s.regen) {
      warnings.push(`${s.name}: no rebuild (this server has no geometry kernel), so its parts cannot be checked.`);
      continue;
    }
    for (const b of s.regen.bodies) {
      const name = partName(s.ps, b);
      if (!matches(o.parts, s, b.id, name)) continue;
      if (s.regen.members?.[b.id]) {
        skipped.push({ studio: s.name, name, reason: "a frame member (cut it from stock)" });
        continue;
      }
      // A sheet-metal body is a thin solid (kind "sheet"); only open surfaces cannot be printed.
      if (b.kind === "surface") {
        skipped.push({ studio: s.name, name, reason: "a surface body, not a solid" });
        continue;
      }
      if (!b.mesh || b.mesh.positions.length < 9) {
        skipped.push({ studio: s.name, name, reason: "no mesh" });
        continue;
      }
      const m: Mesh = { pos: b.mesh.positions, idx: b.mesh.indices };
      const own = (s.ps.collections?.parts as Record<string, { material?: string }> | undefined)?.[b.id]?.material;
      const material = o.material ?? (own && FILAMENTS[own] ? own : defMaterial);
      const density = FILAMENTS[material] ?? FILAMENTS.PLA;
      if (!FILAMENTS[material]) warnings.push(`Unknown filament ${JSON.stringify(material)}: used PLA's density.`);
      const volume = b.volume ?? meshVolume(m);
      let area = 0;
      for (let t = 0; t + 2 < m.idx.length; t += 3) {
        const i0 = m.idx[t] * 3, i1 = m.idx[t + 1] * 3, i2 = m.idx[t + 2] * 3;
        const n = cross([m.pos[i1] - m.pos[i0], m.pos[i1 + 1] - m.pos[i0 + 1], m.pos[i1 + 2] - m.pos[i0 + 2]], [m.pos[i2] - m.pos[i0], m.pos[i2 + 1] - m.pos[i0 + 1], m.pos[i2 + 2] - m.pos[i0 + 2]]);
        area += Math.hypot(n[0], n[1], n[2]) / 2;
      }
      const ors = chooseOrientation(b, bed, { margin, angle });
      const best = ors[0];
      const bb = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
      for (let i = 0; i < m.pos.length; i += 3) for (let k = 0; k < 3; k++) (bb.min[k] = Math.min(bb.min[k], m.pos[i + k])), (bb.max[k] = Math.max(bb.max[k], m.pos[i + k]));
      const { mass_g, filament_m } = printMass(volume, area, density, { infill, shell: perimeters * nozzle });
      const flags: string[] = [];
      if (!best.fits) flags.push(`Does not fit the ${bed.join(" × ")} mm bed in any orientation: best is ${best.size.join(" × ")} mm, over by ${best.overflow.map((v, i) => (v > 0 ? `${["X", "Y", "Z"][i]} ${v} mm` : "")).filter(Boolean).join(", ")}. Split it, or use a larger printer.`);
      if (best.overhang_pct > maxPct) flags.push(`${best.overhang_pct} % of the surface overhangs past ${angle}° even in the best orientation (limit ${maxPct} %): plan supports or redesign (chamfer the overhang, or split the part).`);
      if (best.bed_contact < 20 && best.fits) flags.push(`Only ${best.bed_contact} mm² rests on the bed: use a brim or a different orientation.`);
      parts.push({
        id: b.id, name, studio: s.name, volume_mm3: Math.round(volume), area_mm2: Math.round(area),
        size: [r1(bb.max[0] - bb.min[0]), r1(bb.max[1] - bb.min[1]), r1(bb.max[2] - bb.min[2])],
        fits: best.fits, orientation: best, alternatives: ors.slice(1, 4), mass_g: r1(mass_g), filament_m: r3(filament_m), material, flags,
      });
    }
  }
  if (!parts.length) warnings.push("No parts to check.");
  return {
    printer: { name: o.bed || o.nozzle ? `${preset.name} (custom)` : preset.name, bed, nozzle },
    settings: { infill, perimeters, material: defMaterial, density: FILAMENTS[defMaterial] ?? FILAMENTS.PLA, overhang_angle: angle, max_overhang_pct: maxPct, bed_margin: margin },
    parts,
    totals: { parts: parts.length, fit: parts.filter((p) => p.fits).length, flagged: parts.filter((p) => p.flags.length).length, mass_g: r1(parts.reduce((s, p) => s + p.mass_g, 0)) },
    skipped, warnings,
  };
}

/** One line per part for a person: "Bracket: fits, 2 % overhang flat on face … , 14.2 g". */
export function printSummary(r: PrintResult): string[] {
  return r.parts.map((p) => `${p.name}: ${p.fits ? "fits" : "DOES NOT FIT"}, ${p.orientation.label}, ${p.orientation.overhang_pct} % overhang, ${p.orientation.size.join(" × ")} mm, ${p.mass_g} g at ${r.settings.infill} % infill${p.flags.length ? ` — ${p.flags.length} flag${p.flags.length === 1 ? "" : "s"}` : ""}`);
}
