/** The Recognised features panel's rows (R7-D): ai-core's recognised features grouped by kind and size. */
import type { RecognizedFeature } from "@graphicad/ai-core";

export interface RecognizedRow {
  key: string;
  kind: string;
  /** "Hole Ø3.2", "Fillet r0.8". */
  label: string;
  /** "through · M3 clearance (close)", "convex". */
  detail: string;
  features: RecognizedFeature[];
  /** Holes: the current diameter. */
  diameter?: number;
}

const ORDER = ["hole", "fillet", "chamfer", "boss"];
const n = (v: number | undefined) => (v == null ? "" : String(Math.round(v * 1000) / 1000));

export function recognizedRows(features: readonly RecognizedFeature[]): RecognizedRow[] {
  const rows = new Map<string, RecognizedRow>();
  for (const f of features) {
    const p = f.params;
    const size = f.kind === "fillet" ? `r${n(p.radius)}` : f.kind === "chamfer" ? `${n(p.width)} wide` : `Ø${n(p.diameter)}`;
    const bits = [
      f.kind === "hole" ? (p.through ? "through" : `blind ${n(p.depth)} deep`) : "",
      p.counterbore ? `counterbore Ø${n(p.counterbore.diameter)}` : "",
      p.countersink ? `countersink Ø${n(p.countersink.diameter)}` : "",
      f.kind === "fillet" ? (p.convex ? "round" : "fillet") : "",
      f.kind === "boss" ? `${n(p.height)} high` : "",
      f.fits ?? "",
    ].filter(Boolean);
    const key = `${f.kind}:${size}:${bits.join("|")}`;
    const label = `${f.kind[0].toUpperCase()}${f.kind.slice(1)} ${size}`;
    const row = rows.get(key) ?? { key, kind: f.kind, label, detail: bits.join(" · "), features: [], ...(f.kind === "hole" ? { diameter: p.diameter } : {}) };
    row.features.push(f);
    rows.set(key, row);
  }
  return [...rows.values()].sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || a.label.localeCompare(b.label, undefined, { numeric: true }));
}
