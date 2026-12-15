/**
 * Which assembly instances are GT2 pulleys or idlers, read from their
 * library tabs. Light (no catalogue), so the assembly can ask it while it
 * decides whether "Belt between pulleys" is on.
 */
import type { Document, PartStudio, Tab } from "../types";
import type { M16 } from "./fasteners";
import { libraryMeta } from "./meta";

/** What the belt needs to know about one pulley in the assembly. */
export interface PulleySite {
  instance: string;
  name: string;
  teeth: number;
  /** Instance transform (pulley space → assembly). */
  transform: M16;
  /** Where the running section starts along the pulley's own +Z, and how wide it is (mm). */
  bandStart: number;
  bandWidth: number;
}

const studio = (t: Tab | undefined): (PartStudio & { type: "part_studio" }) | null => (t?.kind.type === "part_studio" ? (t.kind as PartStudio & { type: "part_studio" }) : null);

/** "7 mm" → 7, "20" → 20; NaN for anything that is not a plain number. */
const numeric = (expr: string | undefined) => (expr == null ? NaN : Number(String(expr).trim().replace(/\s*mm$/, "")));

/**
 * The pulley an instance is, when it is a library GT2 pulley or idler, from
 * its tab's variables and configuration; null for anything else.
 */
export function pulleySite(doc: Document, inst: { id: string; name: string; transform: M16; source: { tab: string; configuration?: string | null } }): PulleySite | null {
  const meta = libraryMeta(doc, inst.source.tab);
  if (meta?.family !== "gt2-pulley" && meta?.family !== "gt2-idler") return null;
  const ps = studio(doc.tabs[inst.source.tab]);
  if (!ps) return null;
  const vars = { ...ps.variables, ...(inst.source.configuration ? ps.configurations?.[inst.source.configuration] ?? {} : {}) };
  const teeth = numeric(vars.teeth), hub = numeric(vars.hub_l ?? "0"), flange = numeric(vars.flange_t ?? "1"), width = numeric(vars.tooth_w ?? "7");
  if (![teeth, hub, flange, width].every(Number.isFinite) || teeth < 8) return null;
  return { instance: inst.id, name: inst.name, teeth: Math.round(teeth), transform: inst.transform, bandStart: hub + flange, bandWidth: width };
}
