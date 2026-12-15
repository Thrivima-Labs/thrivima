/**
 * Reference tokens (contract C1): "plane:top", "axis:x", "face:<fid>.<name>",
 * "edge:<face>|<face>", "body:<id>", "feature:<id>", "region:<sketch>:<id>",
 * "spoint:<sketch>:<id>", "sline:<sketch>:<id>". What each selection field
 * accepts matches apps/web/src/partstudio/references.ts.
 */
import type { Select } from "./types";

export function acceptsRef(select: Select, ref: string): boolean {
  const kind = ref.split(":")[0];
  switch (select) {
    case "edges": return kind === "edge" || kind === "face";
    case "faces":
    case "planar_faces": return kind === "face";
    // A construction Plane feature is "feature:<id>" (gc-features `plane_frame`).
    case "plane": return kind === "face" || kind === "plane" || kind === "feature";
    case "bodies": return kind === "body";
    case "features": return kind === "feature" || kind === "body";
    case "sketch_regions": return kind === "region" || kind === "face";
    case "sketch_points": return kind === "spoint";
    case "axis": return kind === "axis" || kind === "sline" || kind === "edge";
    // 3D-sketch, helix and composite curves (R6) are paths too: `curve:<feature>[:<entity>]`.
    case "path": return kind === "sline" || kind === "edge" || kind === "curve";
    case "vertices": return kind === "vertex";
    case "surfaces": return kind === "body" || kind === "face";
    case "connector": return kind === "face" || kind === "edge" || kind === "vertex" || kind === "plane" || kind === "feature" || kind === "spoint";
  }
}

/** What a field accepts, as a model needs to hear it. */
export function refHelp(select: Select): string {
  switch (select) {
    case "edges": return 'edge refs ("edge:…") or face refs ("face:…", meaning every edge of that face); find them with find_edges / find_faces';
    case "faces": return 'face refs ("face:…"); find them with find_faces';
    case "planar_faces": return 'planar face refs ("face:…"); find them with find_faces type "plane"';
    case "plane": return '"plane:top", "plane:front", "plane:right", a Plane feature ("feature:<id>", from add_plane) or a planar face ref ("face:…")';
    case "bodies": return 'part refs ("body:<id>"); list them with list_bodies';
    case "features": return 'feature refs ("feature:<feature id>") or part refs ("body:<id>")';
    case "sketch_regions": return 'sketch regions ("region:<sketch id>:<region id>", from create_sketch\'s result) or planar faces';
    case "sketch_points": return 'sketch points ("spoint:<sketch id>:<point id>", from create_sketch\'s result)';
    case "axis": return '"axis:x", "axis:y", "axis:z", a sketch line ("sline:<sketch id>:<line id>") or a straight edge ("edge:…")';
    case "path": return 'sketch curves ("sline:<sketch id>:<entity id>"), 3D-sketch or curve-feature curves ("curve:<feature id>:<entity id>", or "curve:<feature id>" for all of it) or edges ("edge:…")';
    case "vertices": return 'vertex refs ("vertex:…")';
    case "connector": return 'one face ("face:…", a planar face at its centre, a round face on its axis), edge ("edge:…", a circle at its centre, a straight edge at its middle), vertex ("vertex:…"), plane ("plane:top", a Plane feature "feature:<id>") or sketch point ("spoint:…"); find them with find_faces / find_edges, or mate_points for every point of a part with its ref';
    case "surfaces": return 'surface parts ("body:<id>", meaning all its faces; list_bodies shows kind "surface") or single faces ("face:…", also faces of solids, which are copied); surface_info describes a surface';
  }
}

export const PRINCIPAL_PLANES = ["plane:top", "plane:front", "plane:right"] as const;
export const PRINCIPAL_AXES = ["axis:x", "axis:y", "axis:z"] as const;

/**
 * Forgiving spellings models use, made canonical: "top" → "plane:top" in a
 * plane field, "x" or "+X" → "axis:x" in an axis field, a bare feature id →
 * "feature:<id>" in a features field.
 */
export function canonicalRef(select: Select, ref: string): string {
  const r = ref.trim();
  if (r.includes(":")) {
    const [kind, ...rest] = r.split(":");
    const k = kind.toLowerCase();
    const low = rest.join(":").toLowerCase();
    // "plane:<id>" for a Plane feature is how models write it; the document says "feature:<id>".
    if (k === "plane" && select === "plane" && !["top", "front", "right"].includes(low)) return `feature:${rest.join(":")}`;
    if (k === "plane" || k === "axis") return `${k}:${low}`;
    return r;
  }
  const low = r.toLowerCase();
  if (select === "plane" && ["top", "front", "right", "xy", "xz", "yz"].includes(low)) {
    return `plane:${low === "xy" ? "top" : low === "xz" ? "front" : low === "yz" ? "right" : low}`;
  }
  if (select === "axis" && /^[+-]?[xyz]$/.test(low)) return `axis:${low.replace(/^[+-]/, "")}`;
  if (select === "features") return `feature:${r}`;
  if (select === "bodies") return `body:${r}`;
  return r;
}

/** The sketch feature a sketch-entity ref lives on ("region:<sketch>:<id>"), or null. */
export function sketchOfRef(ref: string): string | null {
  return /^(?:region|spoint|sline):([^:]+):/.exec(ref)?.[1] ?? null;
}

/** The id of the feature that made a face, from its persistent name ("face:<fid>.end"). */
export function featureOfFace(ref: string): string | null {
  const name = ref.startsWith("face:") ? ref.slice(5) : ref;
  const dot = name.indexOf(".");
  return dot > 0 ? name.slice(0, dot) : null;
}
