/**
 * Tool libraries from other CAM systems into the Manufacture tab's tools:
 * Autodesk Fusion / HSM tool libraries (JSON, the format Fusion's Tool Library
 * exports, inside a .tools zip or bare) and CSV tool lists with a header row.
 * Sizes become millimetres; tool kinds gc-cam does not model are listed as
 * skipped with the reason, never guessed.
 */
import type { CamTool, ToolKind } from "./cam";

export interface ImportedTools {
  tools: CamTool[];
  skipped: { name: string; reason: string }[];
  format: "fusion-json" | "csv";
}

/** Fusion tool types → gc-cam kinds. */
const FUSION_KIND: Record<string, ToolKind> = {
  "flat end mill": "flat", "face mill": "flat", "slot mill": "flat", "tapered mill": "flat",
  "ball end mill": "ball", "lollipop mill": "ball",
  "bull nose end mill": "bull", "radius mill": "bull",
  "drill": "drill", "center drill": "spot", "spot drill": "spot",
  "chamfer mill": "chamfer", "counter sink": "chamfer",
};

const n = (v: unknown): number | undefined => {
  const x = typeof v === "string" ? Number(v.replace(",", ".")) : typeof v === "number" ? v : NaN;
  return Number.isFinite(x) ? x : undefined;
};

function fusion(json: unknown): ImportedTools {
  const list = Array.isArray(json) ? json : Array.isArray((json as { data?: unknown[] })?.data) ? (json as { data: unknown[] }).data : null;
  if (!list) throw new Error("Not a Fusion tool library: expected { data: [tools] }.");
  const tools: CamTool[] = [];
  const skipped: ImportedTools["skipped"] = [];
  for (const raw of list) {
    const t = raw as Record<string, unknown> & { geometry?: Record<string, unknown>; "post-process"?: Record<string, unknown> };
    const type = String(t.type ?? "").toLowerCase();
    const name = String(t.description || t["product-id"] || type || "tool");
    if (type === "holder" || type === "probe") continue;
    const kind = FUSION_KIND[type];
    if (!kind) {
      skipped.push({ name, reason: `${type || "unknown type"}: not a tool gc-cam models (end mills, drills, spot drills, chamfer mills)` });
      continue;
    }
    const g = t.geometry ?? {};
    const k = String(t.unit ?? "millimeters").toLowerCase().startsWith("inch") ? 25.4 : 1;
    const mm = (v: unknown) => (n(v) != null ? Math.round(n(v)! * k * 10000) / 10000 : undefined);
    const diameter = mm(g.DC);
    if (!diameter || diameter <= 0) {
      skipped.push({ name, reason: "no cutting diameter (DC)" });
      continue;
    }
    const taper = n(g.TA);
    const tool: CamTool = {
      name: `${name}${t.vendor ? ` (${String(t.vendor)})` : ""}`.slice(0, 80),
      number: Math.round(n(t["post-process"]?.number) ?? tools.length + 1),
      kind,
      diameter,
      ...(mm(g.RE) != null && kind === "bull" ? { corner_radius: mm(g.RE) } : {}),
      ...(n(g.SIG) != null && (kind === "drill" || kind === "spot") ? { tip_angle: n(g.SIG) } : {}),
      ...(taper != null && kind === "chamfer" ? { tip_angle: 2 * taper } : {}),
      ...(mm(g["tip-diameter"]) != null ? { tip_diameter: mm(g["tip-diameter"]) } : {}),
      ...(n(g.NOF) != null ? { flutes: Math.round(n(g.NOF)!) } : {}),
      ...(mm(g.LCF) != null ? { flute_length: mm(g.LCF) } : {}),
      ...(mm(g.OAL) != null ? { overall_length: mm(g.OAL) } : {}),
      ...(mm(g.LB) != null ? { stickout: mm(g.LB) } : {}),
      ...(mm(g.SFDM) != null ? { shank_diameter: mm(g.SFDM) } : {}),
      ...(typeof t.BMC === "string" ? { material: /hss|high speed/i.test(t.BMC) ? "hss" : "carbide" } : {}),
      ...(t.vendor ? { vendor: String(t.vendor) } : {}),
    };
    tools.push(tool);
  }
  return { tools, skipped, format: "fusion-json" };
}

/** Header aliases for CSV tool lists. */
const COLS: Record<string, keyof CamTool | "unit"> = {
  t: "number", number: "number", "tool number": "number", tool: "name", name: "name", description: "name",
  type: "kind", kind: "kind", diameter: "diameter", dia: "diameter", d: "diameter", dc: "diameter",
  flutes: "flutes", nof: "flutes", "flute length": "flute_length", flute_length: "flute_length", lcf: "flute_length",
  "corner radius": "corner_radius", corner_radius: "corner_radius", re: "corner_radius",
  "tip angle": "tip_angle", tip_angle: "tip_angle", sig: "tip_angle",
  stickout: "stickout", "stick-out": "stickout", "stick out": "stickout", lb: "stickout",
  "overall length": "overall_length", oal: "overall_length", material: "material", vendor: "vendor", unit: "unit", units: "unit",
};

function splitCsv(line: string): string[] {
  const out: string[] = [];
  let cur = "", q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"' && line[i + 1] === '"') (cur += '"'), i++;
      else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === "," || c === ";" || c === "\t") (out.push(cur), (cur = ""));
    else cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

function kindOf(s: string): ToolKind | null {
  const k = s.toLowerCase();
  if (FUSION_KIND[k]) return FUSION_KIND[k];
  if (/ball/.test(k)) return "ball";
  if (/bull|corner|radius/.test(k)) return "bull";
  if (/spot|cent(er|re) drill/.test(k)) return "spot";
  if (/drill/.test(k)) return "drill";
  if (/chamfer|countersink|engrav|v-?bit/.test(k)) return "chamfer";
  if (/flat|end ?mill|square|face/.test(k)) return "flat";
  return null;
}

function csv(text: string): ImportedTools {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith("#"));
  if (lines.length < 2) throw new Error("The CSV needs a header row and at least one tool.");
  const head = splitCsv(lines[0]).map((h) => COLS[h.toLowerCase().replace(/\s*\(.*\)$/, "").trim()]);
  if (!head.includes("diameter")) throw new Error("The CSV has no diameter column (diameter, dia, DC).");
  const tools: CamTool[] = [];
  const skipped: ImportedTools["skipped"] = [];
  for (const line of lines.slice(1)) {
    const cells = splitCsv(line);
    const row: Record<string, string> = {};
    head.forEach((h, i) => h && (row[h] = cells[i] ?? ""));
    const k = /inch|^in$/i.test(row.unit ?? "") ? 25.4 : 1;
    const name = row.name || `Tool ${tools.length + 1}`;
    const kind = kindOf(row.kind || name);
    const diameter = n(row.diameter);
    if (!kind) {
      skipped.push({ name, reason: `type ${JSON.stringify(row.kind ?? "")} is not one gc-cam models` });
      continue;
    }
    if (!diameter || diameter <= 0) {
      skipped.push({ name, reason: "no diameter" });
      continue;
    }
    const mm = (v: string | undefined) => (n(v) != null ? Math.round(n(v)! * k * 10000) / 10000 : undefined);
    tools.push({
      name, kind, number: Math.round(n(row.number) ?? tools.length + 1), diameter: mm(row.diameter)!,
      ...(mm(row.flute_length) != null ? { flute_length: mm(row.flute_length) } : {}),
      ...(n(row.flutes) != null ? { flutes: Math.round(n(row.flutes)!) } : {}),
      ...(mm(row.corner_radius) != null ? { corner_radius: mm(row.corner_radius) } : {}),
      ...(n(row.tip_angle) != null ? { tip_angle: n(row.tip_angle) } : {}),
      ...(mm(row.stickout) != null ? { stickout: mm(row.stickout) } : {}),
      ...(mm(row.overall_length) != null ? { overall_length: mm(row.overall_length) } : {}),
      ...(row.material ? { material: /hss/i.test(row.material) ? "hss" : "carbide" } : {}),
      ...(row.vendor ? { vendor: row.vendor } : {}),
    });
  }
  return { tools, skipped, format: "csv" };
}

/** A tool library file's text (Fusion JSON or CSV) as gc-cam tools. Throws with the reason when it is neither. */
export function importToolLibrary(text: string): ImportedTools {
  const t = text.replace(/^﻿/, "").trim();
  if (t.startsWith("{") || t.startsWith("[")) return fusion(JSON.parse(t));
  return csv(t);
}

/** Tool numbers that do not clash with the ones already in use: an imported T1 becomes the next free number when T1 is taken. */
export function renumber(tools: readonly CamTool[], taken: Iterable<number>): CamTool[] {
  const used = new Set(taken);
  return tools.map((t) => {
    let num = t.number;
    while (used.has(num)) num++;
    used.add(num);
    return num === t.number ? t : { ...t, number: num };
  });
}
