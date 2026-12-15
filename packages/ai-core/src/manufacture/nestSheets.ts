/**
 * The cut list nested on stock: parts are grouped by material and thickness
 * (one sheet is one material at one thickness), each group nested with its
 * own stock size, and the result carries everything the exports need.
 */
import type { CutListOptions, CutListResult, FlatPart } from "./flat";
import { cutList, type ManufactureDoc } from "./flat";
import { loopPolygon, type P2, r1, r3 } from "./geom";
import { nest, type NestedSheet, type NestPartIn, type Placement } from "./nest";

export interface StockSheet {
  /** Matches parts of this material (case-insensitive); absent for any. */
  material?: string;
  /** Matches this thickness within 0.01 mm; absent for any. */
  thickness?: number;
  width: number;
  height: number;
}

export interface NestSheetsOptions extends CutListOptions {
  /** Default stock sheet, mm; a 4 × 8 ft sheet (1220 × 2440) when absent. */
  sheet?: [number, number];
  /** Sheets for particular materials or thicknesses, first match wins; `sheet` for the rest. */
  stock?: StockSheet[];
  /** Clear border on every sheet, mm (default 5). */
  margin?: number;
  /** Least gap between parts, mm (default the thicker of 3 mm and the material thickness). */
  spacing?: number;
  /** Turn parts by 90° steps (default true); parts marked grain are only turned 180°. */
  rotate?: boolean;
  /** Most sheets per material and thickness; the rest is reported unplaced. */
  max_sheets?: number;
  /** Nest small parts in larger parts' cut-outs (default true). */
  part_in_part?: boolean;
}

export const DEFAULT_SHEET: [number, number] = [1220, 2440];

export interface SheetOut extends NestedSheet {
  /** "S01": over the whole job. */
  label: string;
  material: string;
  thickness: number;
  /** Placements by part key, with the part's name. */
  placements: Placement[];
  stock: "default" | "stock list";
}

export interface NestSheetsResult {
  sheets: SheetOut[];
  unplaced: { key: string; name: string; copy: number; material: string; thickness: number; reason: string }[];
  /** Per material and thickness. */
  groups: { material: string; thickness: number; sheet: [number, number]; sheets: number; pieces: number; utilisation: number; used_area_mm2: number }[];
  totals: { sheets: number; pieces: number; sheet_area_mm2: number; used_area_mm2: number; utilisation: number };
  cut: CutListResult;
  options: { sheet: [number, number]; stock: StockSheet[]; margin: number; spacing: number | null; rotate: boolean };
  warnings: string[];
}

const same = (a: string | null | undefined, b: string) => (a ?? "").trim().toLowerCase() === b.trim().toLowerCase();

function stockFor(o: NestSheetsOptions, material: string, thickness: number): { size: [number, number]; from: SheetOut["stock"] } {
  const hit = o.stock?.find((s) => (!s.material || same(s.material, material)) && (s.thickness == null || Math.abs(s.thickness - thickness) < 0.01));
  return hit ? { size: [hit.width, hit.height], from: "stock list" } : { size: o.sheet ?? DEFAULT_SHEET, from: "default" };
}

/** A part as the nester sees it: its outer outline, its cut-outs (other parts may nest in them) and net area. */
export function nestInput(p: FlatPart, quantity: number): NestPartIn {
  const outer = p.loops.find((l) => l.outer) ?? p.loops[0];
  const holes = p.loops.filter((l) => l !== outer && !l.outer).map((l) => loopPolygon(l.edges, 0.05) as P2[]);
  return { id: p.key, name: p.name, outline: loopPolygon(outer.edges, 0.05) as P2[], area: p.area, quantity, ...(holes.length ? { holes } : {}), ...(p.grain ? { rotations: [0, 180] } : {}) };
}

export function nestSheets(doc: ManufactureDoc, o: NestSheetsOptions = {}, precomputed?: CutListResult): NestSheetsResult {
  const cut = precomputed ?? cutList(doc, o);
  const margin = o.margin ?? 5;
  const rotations = o.rotate === false ? [0] : [0, 90, 180, 270];
  const groups = new Map<string, FlatPart[]>();
  for (const p of cut.parts) {
    if (!(cut.quantities[p.key] > 0)) continue;
    const k = JSON.stringify([p.material ?? "unspecified", r3(p.thickness)]);
    groups.set(k, [...(groups.get(k) ?? []), p]);
  }
  const sheets: SheetOut[] = [];
  const unplaced: NestSheetsResult["unplaced"] = [];
  const outGroups: NestSheetsResult["groups"] = [];
  const keys = [...groups.keys()].sort((a, b) => {
    const [ma, ta] = JSON.parse(a) as [string, number], [mb, tb] = JSON.parse(b) as [string, number];
    return ma.localeCompare(mb) || ta - tb;
  });
  const warnings = [...cut.warnings];
  for (const k of keys) {
    const [material, thickness] = JSON.parse(k) as [string, number];
    const parts = groups.get(k)!;
    const { size, from } = stockFor(o, material, thickness);
    const spacing = o.spacing ?? Math.max(3, thickness);
    const r = nest(parts.map((p) => nestInput(p, cut.quantities[p.key])), { width: size[0], height: size[1], margin, spacing, rotations, partInPart: o.part_in_part !== false, ...(o.max_sheets != null ? { maxSheets: o.max_sheets } : {}) });
    for (const s of r.sheets) sheets.push({ ...s, label: "", material, thickness, stock: from });
    for (const u of r.unplaced) unplaced.push({ key: u.id, name: u.name, copy: u.copy, material, thickness, reason: u.reason });
    const used = r.sheets.reduce((a, s) => a + s.used_area, 0);
    outGroups.push({ material, thickness, sheet: size, sheets: r.sheets.length, pieces: r.sheets.reduce((a, s) => a + s.placements.length, 0), utilisation: r.sheets.length ? used / (r.sheets.length * size[0] * size[1]) : 0, used_area_mm2: Math.round(used) });
  }
  sheets.forEach((s, i) => (s.label = `S${String(i + 1).padStart(2, "0")}`));
  if (material_unspecified(cut)) warnings.push("Some parts have no material: they are nested together as \"unspecified\" at their thickness. Set a material on each part (set_part) to separate them.");
  for (const u of unplaced) warnings.push(`${u.name}${u.copy > 1 ? ` (copy ${u.copy})` : ""}: ${u.reason}`);
  const sheetArea = sheets.reduce((a, s) => a + s.width * s.height, 0);
  const usedArea = sheets.reduce((a, s) => a + s.used_area, 0);
  return {
    sheets, unplaced, groups: outGroups, cut,
    totals: { sheets: sheets.length, pieces: sheets.reduce((a, s) => a + s.placements.length, 0), sheet_area_mm2: Math.round(sheetArea), used_area_mm2: Math.round(usedArea), utilisation: sheetArea ? usedArea / sheetArea : 0 },
    options: { sheet: o.sheet ?? DEFAULT_SHEET, stock: o.stock ?? [], margin, spacing: o.spacing ?? null, rotate: o.rotate !== false },
    warnings,
  };
}

const material_unspecified = (c: CutListResult) => c.parts.some((p) => p.material == null && c.quantities[p.key] > 0);

/** "63.4 %". */
export const pct = (u: number) => `${r1(u * 100)} %`;
