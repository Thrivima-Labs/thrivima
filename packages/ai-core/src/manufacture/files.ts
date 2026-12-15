/**
 * The files of a nest job: per-sheet DXF, per-part DXF, the cut-list CSV and
 * a JSON manifest tying them together. Pure: the file list comes back with
 * names and contents; the app zips it, the MCP tool writes it to a folder.
 */
import { layerSafe, partDxf, sheetDxf, sheetSvg, LAYERS, type LayerMode } from "./dxf";
import type { CutRow, FlatPart } from "./flat";
import { r1, r3 } from "./geom";
import type { NestSheetsResult } from "./nestSheets";

export interface OutFile { path: string; text: string; mime: string; about: string }

const cell = (v: string | number | undefined) => {
  const s = v == null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export const CUT_CSV_HEADER = "Item,Name,Material,Thickness (mm),Qty,Length (mm),Width (mm),Area (mm2),Holes,Bends,Mass each (kg),Source,Notes";

/** The cut list as CSV, one row per distinct flat part (quantities summed), millimetres. */
export function cutCsv(rows: readonly CutRow[]): string {
  const lines = rows.map((r) => [r.item, cell(r.name), cell(r.material), r.thickness, r.quantity, r.length, r.width, r.area_mm2, r.holes, r.bends, r.mass_kg ?? "", r.source === "sheet_metal" ? "sheet metal flat pattern" : "projection", cell(r.notes.join(" "))].join(","));
  return [CUT_CSV_HEADER, ...lines].join("\n");
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9.]+/g, "-").replace(/^-+|-+$/g, "") || "part";

/** Unique file names for the parts: the part's name, then -2, -3 when two share one. */
export function partFileNames(parts: readonly FlatPart[]): Map<string, string> {
  const used = new Map<string, number>();
  const out = new Map<string, string>();
  for (const p of parts) {
    const base = slug(p.name);
    const k = (used.get(base) ?? 0) + 1;
    used.set(base, k);
    out.set(p.key, k === 1 ? `${base}.dxf` : `${base}-${k}.dxf`);
  }
  return out;
}

export interface JobFilesOptions { layers?: LayerMode; /** Fixed for tests; the time of the call otherwise. */ generated?: string; document?: string; version?: string }

/** Everything a shop needs, from a nest result. */
export function jobFiles(r: NestSheetsResult, o: JobFilesOptions = {}): OutFile[] {
  const mode = o.layers ?? "kind";
  const byKey = new Map(r.cut.parts.map((p) => [p.key, p]));
  const files: OutFile[] = [];
  const sheetFiles = new Map<string, string>();
  for (const s of r.sheets) {
    const path = `sheets/${slug(s.material)}_${r3(s.thickness)}mm_${s.label}.dxf`;
    sheetFiles.set(s.label, path);
    files.push({ path, mime: "image/vnd.dxf", text: sheetDxf(s, byKey, mode), about: `${s.label}: ${s.material} ${s.thickness} mm, ${s.width} × ${s.height} mm, ${s.placements.length} parts, ${r1(s.utilisation * 100)} % used` });
  }
  const names = partFileNames(r.cut.parts.filter((p) => r.cut.quantities[p.key] > 0));
  for (const p of r.cut.parts) {
    const f = names.get(p.key);
    if (f) files.push({ path: `parts/${f}`, mime: "image/vnd.dxf", text: partDxf(p, mode), about: `${p.name}: one flat, ${r1(p.size[0])} × ${r1(p.size[1])} mm` });
  }
  files.push({ path: "cut-list.csv", mime: "text/csv", text: cutCsv(r.cut.rows), about: "the cut list" });
  const manifest = {
    format: "thrivima-cut-job/1",
    units: "mm",
    document: o.document ?? null,
    generated: o.generated ?? new Date().toISOString(),
    layers: { mode, names: Object.fromEntries(Object.entries(LAYERS).map(([k, v]) => [k, v.about])) },
    options: r.options,
    totals: { ...r.totals, utilisation: Math.round(r.totals.utilisation * 1e4) / 1e4, parts: r.cut.totals },
    groups: r.groups.map((g) => ({ ...g, utilisation: Math.round(g.utilisation * 1e4) / 1e4 })),
    sheets: r.sheets.map((s) => ({
      label: s.label, file: sheetFiles.get(s.label), material: s.material, thickness_mm: s.thickness, width_mm: s.width, height_mm: s.height,
      utilisation: Math.round(s.utilisation * 1e4) / 1e4, used_area_mm2: Math.round(s.used_area),
      parts: s.placements.map((p) => ({ part: byKey.get(p.id)?.name ?? p.name, key: p.id, copy: p.copy, x_mm: r3(p.x), y_mm: r3(p.y), rotation_deg: p.rotation, width_mm: r1(p.w), height_mm: r1(p.h) })),
    })),
    cut_list: r.cut.rows,
    parts: r.cut.parts.filter((p) => names.has(p.key)).map((p) => ({ key: p.key, name: p.name, file: `parts/${names.get(p.key)}`, quantity: r.cut.quantities[p.key], material: p.material, thickness_mm: r3(p.thickness), source: p.source, size_mm: [r1(p.size[0]), r1(p.size[1])], bends: p.bends.length })),
    unplaced: r.unplaced,
    skipped: r.cut.skipped,
    warnings: r.warnings,
  };
  files.push({ path: "manifest.json", mime: "application/json", text: `${JSON.stringify(manifest, null, 2)}\n`, about: "everything above, machine readable" });
  return files;
}

/** The SVG picture of each sheet by label, for the app and for a quick look. */
export function sheetPictures(r: NestSheetsResult): Map<string, string> {
  const byKey = new Map(r.cut.parts.map((p) => [p.key, p]));
  return new Map(r.sheets.map((s) => [s.label, sheetSvg(s, byKey)]));
}

export { layerSafe };
