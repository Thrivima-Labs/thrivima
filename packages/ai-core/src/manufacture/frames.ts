/**
 * Extrusion frames: the cut list of the members the frame and weldment
 * features made, as a saw operator reads it: profile, cut length tip to tip,
 * the angle at each end, quantity, material and mass; optionally the bars to
 * buy at a stock length, with the kerf; and the hardware the model records.
 *
 * The frame feature records no hardware (T-nuts, corner brackets, screws), so
 * `hardware.recorded` says so rather than inventing counts; the fasteners that
 * assemblies place are counted separately, from their names, as the BOM does.
 */
import { fastenerInfo, isHardware } from "../hardware";
import type { MemberView } from "../weld";
import { cutListOf, cutText, type CutRow } from "../weld";
import type { Instance } from "../assembly";
import type { ManufactureDoc, StudioSource } from "./flat";
import { r1 } from "./geom";

export interface FrameCutOptions {
  /** Only this Component (id or name). */
  studio?: string;
  /** Stock bar length to plan cuts on, mm. */
  stock_length?: number;
  /** Saw kerf per cut, mm (default 3); only used with stock_length. */
  kerf?: number;
}

export interface FrameRow {
  profile: string;
  designation?: string;
  kind: "member" | "end_cap" | "gusset";
  /** Tip to tip (a plate's largest size), mm. */
  length: number;
  /** Degrees from square at each end, smaller first. */
  end_angles: [number, number];
  /** "Square", "45° / 45°". */
  end_cuts: string;
  quantity: number;
  studio: string;
  parts: string[];
  material?: string;
  mass_kg?: number;
}

export interface Bar { bar: number; cuts: number[]; used: number; waste: number }

export interface FrameCutResult {
  rows: FrameRow[];
  stock: { profile: string; length_mm: number }[];
  bars?: { profile: string; stock_length: number; kerf: number; bars: Bar[]; waste_pct: number; unplaced: number[] }[];
  totals: { members: number; plates: number; mass_kg?: number };
  hardware: { recorded: boolean; counts: { item: string; quantity: number }[]; note: string };
  /** Fasteners the assemblies place, grouped by what their names say they are. */
  assembly_hardware: { item: string; kind: string; quantity: number }[];
  csv: string;
  warnings: string[];
}

const csvCell = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
export const FRAME_CSV_HEADER = "Profile,Length (mm),End A (deg),End B (deg),End cuts,Qty,Material,Mass each (kg),Studio,Parts";

/** First-fit decreasing: pieces on bars of `stockLength`, each cut costing `kerf` (the last on a bar needs none). */
export function planBars(lengths: readonly number[], stockLength: number, kerf: number): { bars: Bar[]; unplaced: number[] } {
  const bars: Bar[] = [];
  const unplaced: number[] = [];
  for (const len of [...lengths].sort((a, b) => b - a)) {
    if (len > stockLength + 1e-9) {
      unplaced.push(len);
      continue;
    }
    const bar = bars.find((b) => b.used + len <= stockLength + 1e-9);
    if (bar) {
      bar.cuts.push(len);
      bar.used += len + kerf;
    } else bars.push({ bar: bars.length + 1, cuts: [len], used: len + kerf, waste: 0 });
  }
  for (const b of bars) {
    // The trailing kerf was counted for every piece; the last cut on a bar does not need one.
    b.used = Math.round((b.used - kerf) * 100) / 100;
    b.waste = Math.round((stockLength - b.used) * 100) / 100;
  }
  return { bars, unplaced };
}

/** Which fasteners the assemblies place: by size and type, from names and the BOM's hardware property. */
export function assemblyHardware(doc: ManufactureDoc): FrameCutResult["assembly_hardware"] {
  const counts = new Map<string, { item: string; kind: string; quantity: number }>();
  for (const a of doc.assemblies)
    for (const i of Object.values(a.data.instances)) {
      if (i.suppressed || i.kind !== "part") continue;
      const f = fastenerOf(doc, i);
      if (!f) continue;
      const c = counts.get(f.label) ?? { item: f.label, kind: f.kind, quantity: 0 };
      c.quantity++;
      counts.set(f.label, c);
    }
  return [...counts.values()].sort((a, b) => a.kind.localeCompare(b.kind) || a.item.localeCompare(b.item));
}

/** The fastener an instance is, from its part's name (the library names parts by size and standard) or its own. */
export function fastenerOf(doc: ManufactureDoc, i: Instance): { label: string; kind: string } | null {
  const s = doc.studios.find((x) => x.id === i.source.tab);
  const props = (s?.ps.collections?.parts as Record<string, Record<string, unknown> & { name?: string }> | undefined)?.[i.source.part];
  const body = s?.regen?.bodies.find((b) => b.id === i.source.part);
  const names = [props?.name, body?.name, i.name].filter((x): x is string => !!x);
  for (const n of names) {
    const f = fastenerInfo(n);
    if (f && isHardware(props, n)) return { label: f.label, kind: f.kind };
  }
  return null;
}

const frameStudios = (doc: ManufactureDoc, o: FrameCutOptions): StudioSource[] =>
  doc.studios.filter((s) => !o.studio || s.id === o.studio || s.name.toLowerCase() === o.studio.toLowerCase());

export function frameCutList(doc: ManufactureDoc, o: FrameCutOptions = {}): FrameCutResult {
  const warnings: string[] = [];
  const rows: FrameRow[] = [];
  let mass = 0, anyMass = false;
  const recorded: Record<string, number> = {};
  for (const s of frameStudios(doc, o)) {
    if (!s.regen) {
      warnings.push(`${s.name}: no rebuild (this server has no geometry kernel), so its frame members cannot be read.`);
      continue;
    }
    const members = (s.regen as { members?: Record<string, MemberView & { hardware?: Record<string, number> }> }).members ?? {};
    if (!Object.keys(members).length) continue;
    const list = cutListOf(s.regen, s.ps, s.name);
    for (const r of list.rows as CutRow[]) {
      const kind = r.kind ?? "member";
      rows.push({
        profile: r.profile, ...(r.designation ? { designation: r.designation } : {}), kind, length: r.length, end_angles: r.angles,
        end_cuts: kind === "member" ? cutText(r.angles) : "Plate", quantity: r.quantity, studio: s.name, parts: r.parts,
        ...(r.material ? { material: r.material } : {}), ...(r.mass_kg != null ? { mass_kg: r.mass_kg } : {}),
      });
      if (r.mass_kg != null) (mass += r.mass_kg * r.quantity), (anyMass = true);
    }
    for (const m of Object.values(members)) {
      if (!m.hardware) continue;
      for (const [k, v] of Object.entries(m.hardware)) recorded[k] = (recorded[k] ?? 0) + v;
    }
  }
  if (!rows.length) warnings.push("No frame members: add_frame makes them from lines in a sketch.");
  const stockMap = new Map<string, number>();
  for (const r of rows) if (r.kind === "member") stockMap.set(r.profile, (stockMap.get(r.profile) ?? 0) + r.length * r.quantity);
  const out: FrameCutResult = {
    rows,
    stock: [...stockMap].map(([profile, l]) => ({ profile, length_mm: r1(l) })),
    totals: { members: rows.filter((r) => r.kind === "member").reduce((n, r) => n + r.quantity, 0), plates: rows.filter((r) => r.kind !== "member").reduce((n, r) => n + r.quantity, 0), ...(anyMass ? { mass_kg: Math.round(mass * 1e3) / 1e3 } : {}) },
    hardware: Object.keys(recorded).length
      ? { recorded: true, counts: Object.entries(recorded).map(([item, quantity]) => ({ item, quantity })), note: "Counts the frame features recorded." }
      : { recorded: false, counts: [], note: "The frame features do not record hardware (T-nuts, corner brackets, screws); assembly_hardware lists the fasteners the assemblies place." },
    assembly_hardware: assemblyHardware(doc),
    csv: "",
    warnings,
  };
  if (o.stock_length != null) {
    const kerf = o.kerf ?? 3;
    out.bars = [];
    for (const [profile] of stockMap) {
      const lens = rows.filter((r) => r.kind === "member" && r.profile === profile).flatMap((r) => Array<number>(r.quantity).fill(r.length));
      const plan = planBars(lens, o.stock_length, kerf);
      const total = plan.bars.length * o.stock_length;
      out.bars.push({ profile, stock_length: o.stock_length, kerf, bars: plan.bars, waste_pct: total ? Math.round(((total - plan.bars.reduce((s, b) => s + b.used, 0)) / total) * 1e3) / 10 : 0, unplaced: plan.unplaced });
      if (plan.unplaced.length) warnings.push(`${profile}: ${plan.unplaced.length} piece${plan.unplaced.length === 1 ? "" : "s"} longer than the ${o.stock_length} mm stock (${plan.unplaced.join(", ")} mm).`);
    }
    if (rows.some((r) => r.kind === "member" && r.end_angles[0] + r.end_angles[1] > 0.05)) warnings.push("Bar plans count each piece at its tip-to-tip length; mitred ends need a little more than that between neighbours.");
  }
  out.csv = frameCsv(rows);
  return out;
}

export function frameCsv(rows: readonly FrameRow[]): string {
  return [FRAME_CSV_HEADER, ...rows.map((r) => [csvCell(r.kind !== "member" && r.designation ? `${r.profile} ${r.designation}` : r.profile), r.length, r.kind === "member" ? r.end_angles[0] : "", r.kind === "member" ? r.end_angles[1] : "", csvCell(r.end_cuts), r.quantity, csvCell(r.material ?? ""), r.mass_kg ?? "", csvCell(r.studio), csvCell(r.parts.join("; "))].join(","))].join("\n");
}
