/**
 * The part properties a drawing sheet's title block and `{{fields}}` read
 * (DT-14, DT-18, R5F-31): those of the part its first base view shows. Shared
 * by the Drawing tab and the MCP `export_drawing` tool, so a PDF an agent
 * exports carries the MATERIAL and MASS the user sees on screen.
 *
 * - MATERIAL: the part's own (its Component's `collections.parts`), else the
 *   one a BOM gives it, the order the BOM tab itself uses.
 * - MASS: a mass entered in a BOM (kg) wins; else volume × density, with the
 *   density the part sets or its material's standard one.
 * - A view of a whole Component shows the shared value when its parts agree,
 *   the values themselves when a few differ, "Various" past that; its mass is
 *   the parts' total, and only when every part has one (a partial sum would
 *   understate it).
 */
import { MATERIALS } from "./materials";
import type { Document } from "./types";

export interface PartInfo {
  id: string;
  name?: string;
  /** Properties from the BOM tabs (part number, material, description, mass in kg…). */
  bom?: Record<string, unknown>;
  /** The material set on the part in its Component. */
  material?: string;
  /** Density (g/cm³) the part sets over its material's standard one. */
  density?: number;
  /** Volume in mm³, as the kernel reports it. */
  volume?: number;
}

/** What a drawing view shows: a Component, and one part of it or all. */
export interface TitleSource {
  tab: string;
  part?: string | null;
}

const text = (v: unknown) => (v == null ? "" : String(v).trim());

/** One value standing for several parts' values. */
export function combine(values: readonly string[], max = 3): string {
  const distinct = [...new Set(values.map((v) => v.trim()).filter(Boolean))];
  if (!distinct.length) return "";
  if (distinct.length === 1) return distinct[0];
  return distinct.length <= max ? distinct.join(", ") : "Various";
}

/** A standard material's density, by name in any case; undefined when unknown. */
function standardDensity(material: string): number | undefined {
  const k = material.trim().toLowerCase();
  const name = Object.keys(MATERIALS).find((m) => m.toLowerCase() === k);
  return name ? MATERIALS[name] : undefined;
}

const materialOf = (p: PartInfo) => text(p.material) || text(p.bom?.material);

/**
 * A part's mass in kg: the one entered in a BOM, else volume (mm³) × density
 * (g/cm³) / 1e6; null when neither is known.
 */
export function partMass(p: PartInfo): number | null {
  const entered = Number(p.bom?.mass);
  if (p.bom?.mass != null && p.bom.mass !== "" && Number.isFinite(entered) && entered > 0) return entered;
  const material = materialOf(p);
  const rho = p.density != null && p.density > 0 ? p.density : material ? standardDensity(material) : undefined;
  if (rho == null || p.volume == null || !Number.isFinite(p.volume) || p.volume <= 0) return null;
  return (p.volume * rho) / 1e6;
}

/**
 * A mass for the title block, with its unit: grams below a kilogram,
 * kilograms above (the app's formatMass rule, so the sheet and the BOM agree).
 */
export function massLabel(kg: number): string {
  const g = kg * 1000;
  if (g >= 1000) return `${round(kg, 3)} kg`;
  if (g > 0 && g < 1) return `${round(g, 2)} g`;
  return `${round(g, 1)} g`;
}

/** Half away from zero on the digits shown, like formatMass (toFixed rounds the binary value). */
function round(v: number, digits: number): string {
  const k = 10 ** digits;
  return (Math.sign(v) * Math.round(Math.abs(v) * k + 1e-9) / k).toFixed(digits);
}

/** The props of one part: its BOM properties, its name, its material and its mass with a unit. */
function ofPart(p: PartInfo): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(p.bom ?? {})) if (text(v)) out[k] = text(v);
  const material = materialOf(p);
  if (material) out.material = material;
  const kg = partMass(p);
  if (kg != null) out.mass = massLabel(kg);
  else delete out.mass;
  out.name = text(p.bom?.name) || p.name || "";
  return out;
}

/**
 * `{{field}}` values for a sheet whose first base view shows `source`.
 * `parts` are the Component's solid parts; `studioName` names it.
 */
export function sheetProps(source: TitleSource | null, parts: readonly PartInfo[], studioName: string, documentName: string): Record<string, string> {
  if (!source) return { document: documentName };
  if (source.part) {
    const p = parts.find((x) => x.id === source.part) ?? { id: source.part };
    const own = ofPart(p);
    return { ...own, name: own.name || studioName, document: documentName };
  }
  if (parts.length === 1) return { ...ofPart(parts[0]), document: documentName };
  const each = parts.map(ofPart);
  const out: Record<string, string> = { name: studioName, document: documentName };
  for (const key of ["material", "part_number", "finish", "vendor"]) {
    const v = combine(each.map((x) => x[key] ?? ""));
    if (v) out[key] = v;
  }
  const masses = parts.map(partMass);
  if (masses.length && masses.every((m) => m != null)) out.mass = massLabel(masses.reduce<number>((a, m) => a + (m ?? 0), 0));
  return out;
}

type Collections = Record<string, Record<string, unknown>>;
const collectionsOf = (doc: Document, tab: string): Collections => {
  const k = doc.tabs[tab]?.kind as { collections?: Collections } | undefined;
  return k?.collections ?? {};
};

/**
 * `sheetProps` from a document: the BOM tabs' properties (the first tab in
 * order wins, as in the app), the Component's own part properties, and the
 * solid bodies its rebuild reports (`volume` in mm³).
 */
export function documentSheetProps(
  doc: Document,
  source: (TitleSource & { configuration?: string | null }) | null,
  bodies: readonly { id: string; name?: string; kind?: string; volume?: number }[],
): Record<string, string> {
  if (!source) return sheetProps(null, [], "", doc.name);
  const ordered = Object.values(doc.tabs).sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : a.id.localeCompare(b.id)));
  const bomProps: Record<string, Record<string, unknown>> = {};
  for (const t of ordered.filter((t) => t.kind.type === "bom").reverse()) Object.assign(bomProps, (collectionsOf(doc, t.id).properties ?? {}) as Record<string, Record<string, unknown>>);
  const own = (collectionsOf(doc, source.tab).parts ?? {}) as Record<string, Record<string, unknown> | undefined>;
  const solids = bodies.filter((b) => b.kind !== "surface");
  const list = solids.length ? solids : source.part ? [{ id: source.part }] : [];
  const cfg = source.configuration ? `@${source.configuration}` : "";
  const parts: PartInfo[] = list.map((b) => {
    const key = `${source.tab}:${b.id}`;
    const o = own[b.id];
    const density = Number(o?.density);
    return {
      id: b.id,
      name: text(o?.name) || ("name" in b ? b.name : undefined),
      // A configuration's own BOM properties override the part's, as on its BOM line.
      bom: { ...(bomProps[key] ?? {}), ...(cfg ? bomProps[key + cfg] ?? {} : {}) },
      material: text(o?.material) || undefined,
      density: Number.isFinite(density) && density > 0 ? density : undefined,
      volume: "volume" in b ? b.volume : undefined,
    };
  });
  return sheetProps(source, parts, doc.tabs[source.tab]?.name ?? "", doc.name);
}
