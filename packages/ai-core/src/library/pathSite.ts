/**
 * What a path drive needs to know about a library part picked as one of its
 * nodes: the kind of node, where its running section is, its rim radius and
 * tooth count, or for an extrusion the straight run it gives a rail. Light
 * (no catalogue), so the Assembly tab can ask while the user picks.
 */
import type { PathNodeKind } from "../pathDrive";
import type { Document, PartStudio, Tab, Vec3 } from "../types";
import { libraryMeta } from "./meta";

export interface PathSite {
  kind: PathNodeKind;
  /** Rim radius (mm); for a rail, half the profile. */
  radius: number;
  teeth?: number;
  /** In the part's frame: the running section's centre on the axis, or a rail's start. */
  center: Vec3;
  /** Rails: the far end. */
  end?: Vec3;
}

const studio = (t: Tab | undefined): (PartStudio & { type: "part_studio" }) | null => (t?.kind.type === "part_studio" ? (t.kind as PartStudio & { type: "part_studio" }) : null);
const numeric = (expr: string | undefined, dflt: number) => {
  const v = expr == null ? NaN : Number(String(expr).trim().replace(/\s*mm$/, ""));
  return Number.isFinite(v) ? v : dflt;
};

/** The node a library part makes, or null for anything that is not a pulley, idler, sprocket or extrusion. */
export function pathSite(doc: Document, inst: { source: { tab: string; configuration?: string | null } }): PathSite | null {
  const meta = libraryMeta(doc, inst.source.tab);
  const ps = studio(doc.tabs[inst.source.tab]);
  if (!meta || !ps) return null;
  const vars = { ...ps.variables, ...(inst.source.configuration ? ps.configurations?.[inst.source.configuration] ?? {} : {}) };
  const v = (k: string, d: number) => numeric(vars[k], d);
  switch (meta.family) {
    case "gt2-pulley":
    case "gt2-idler": {
      const teeth = Math.round(v("teeth", 20));
      // Outside diameter = pitch diameter − 0.508 mm (Gates GT2); the band sits above the hub and the lower flange.
      return {
        kind: meta.family === "gt2-idler" ? "idler" : "pulley",
        radius: ((teeth * 2) / Math.PI - 0.508) / 2,
        teeth,
        center: [0, 0, v("hub_l", 0) + v("flange_t", 1) + v("tooth_w", 7) / 2],
      };
    }
    case "chain-sprocket": {
      const teeth = Math.round(v("teeth", 44));
      return { kind: meta.variant === "jockey" ? "idler" : "sprocket", radius: (teeth * v("pitch", 12.7)) / (2 * Math.PI), teeth, center: [0, 0, v("tooth_w", 2) / 2] };
    }
    case "extrusion":
      return { kind: "rail", radius: 10, center: [0, 0, 0], end: [0, 0, v("length", 300)] };
    default:
      return null;
  }
}
