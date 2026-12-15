/**
 * Mass properties of a Component's parts (plan §4.6 item 15): each part as
 * an item of the shared report (massprops/report.ts). The kernel gives each
 * solid's volume, area, centroid and inertia tensor at unit density, exactly
 * from the B-rep; a part the kernel sent no tensor for (an older server, a
 * mesh-only body) is integrated from its display mesh instead. Mass comes
 * from the part's density (Properties, then the BOM's material).
 */
import { meshMassProps } from "../massprops/mesh";
import type { FaceForDims, MassItem } from "../massprops/report";
import type { V3 } from "../massprops/rigid";
import type { RegenBody } from "./regen";

export interface PartMassRow {
  body: Pick<RegenBody, "id" | "name" | "kind" | "positions" | "indices" | "mass"> & { faceInfo?: RegenBody["faceInfo"]; mass?: RegenBody["mass"] };
  material?: string;
  /** Grams, when the part's density is known. */
  mass?: number;
  /** g/cm³ when known (the part's own or its material's). */
  density?: number;
}

/** The report item of one part, in the Component's frame. */
export function partMassItem(r: PartMassRow): MassItem {
  const b = r.body;
  const m = b.mass;
  let unitInertia = m?.inertia;
  let source: MassItem["source"] = m ? "brep" : undefined;
  let volume = m?.volume, com = m?.com as V3 | undefined;
  // Solids only: a surface or sheet has no volume to weigh.
  if (b.kind === "solid" && (!unitInertia || !m) && b.positions?.length) {
    const p = meshMassProps(b.positions, b.indices ?? null);
    if (p.volume > 0) {
      unitInertia = p.inertia;
      source = "mesh";
      volume ??= p.volume;
      com ??= p.com;
    }
  }
  return {
    id: b.id,
    name: b.name ?? b.id,
    ...(r.material ? { material: r.material } : {}),
    ...(r.density != null ? { density: r.density } : r.mass != null && volume ? { density: (r.mass / volume) * 1000 } : {}),
    ...(r.mass != null ? { mass: r.mass } : {}),
    ...(volume != null ? { volume } : {}),
    ...(m?.area != null ? { area: m.area } : {}),
    ...(com ? { com } : {}),
    ...(unitInertia ? { unitInertia } : {}),
    ...(source ? { source } : {}),
  };
}

/** Planar faces of the parts, for the distance from the centre of mass to the largest one. */
export function planarFaces(rows: readonly PartMassRow[]): FaceForDims[] {
  return rows.flatMap((r) =>
    (r.body.faceInfo ?? []).flatMap((f) => (f.type === "plane" && f.area && f.origin && f.normal ? [{ ref: f.ref, area: f.area, origin: f.origin, normal: f.normal }] : [])),
  );
}

/** The points the parts stand on: their vertices within 0.5 mm of the lowest point along Z. */
export function lowestPartPoints(rows: readonly PartMassRow[], tol = 0.5): V3[] {
  let lo = Infinity;
  for (const r of rows) {
    const p = r.body.positions;
    for (let i = 2; i < (p?.length ?? 0); i += 3) lo = Math.min(lo, p[i]);
  }
  const out: V3[] = [];
  for (const r of rows) {
    const p = r.body.positions;
    for (let i = 0; i + 2 < (p?.length ?? 0); i += 3) if (p[i + 2] <= lo + tol) out.push([p[i], p[i + 1], p[i + 2]]);
  }
  return out;
}
