/** Feature catalogue types (from gc-core via wasm) and helpers. */
import { local } from "../kernel/local";
import type { ParamValue } from "../doc/types";

export type Select =
  | "faces" | "planar_faces" | "edges" | "vertices" | "bodies" | "features"
  | "sketch_regions" | "sketch_points" | "axis" | "plane" | "path" | "connector"
  // R7-A: surface parts (a click on a surface takes the whole surface) or faces of solids.
  | "surfaces";

export type ParamKind =
  | { type: "length" | "angle" | "count" | "scalar" | "bool" | "text" | "data" }
  | { type: "choice"; options: [string, string][] }
  | { type: "refs"; select: Select; min: number; max: number | null };

export interface ParamSpec {
  key: string;
  label: string;
  kind: ParamKind;
  default: ParamValue;
  help?: string;
  visible_when?: [string, string[]];
}

export interface FeatureDef {
  kind: string;
  label: string;
  category: string;
  summary: string;
  params: ParamSpec[];
  shortcut?: string;
}

/**
 * Help kept in the app rather than the catalogue: gc_wasm is at its size
 * budget (tools/build-wasm.mjs), so newer features' longer words live here.
 */
/** Thin walls (gc-features regen/thin.rs), the same on every feature that has them. */
const THIN_HELP: Record<string, string> = {
  thin: "Build a wall instead of the full profile. One side: inside a closed profile (its outside size stays) and left of an open chain; Other side: the opposite; Midplane: centred on the curves; Two thicknesses: one for each side. Operation works as for a full profile.",
  thickness: "Wall thickness; with Two thicknesses, the inside (or left) side's.",
  thickness2: "The outside (or right) side's thickness.",
  thin_curves: "Open sketch lines, arcs or splines to make a wall from: a bent sheet, a channel, a tube from one line. Use these, regions above, or both. Swap One side and Other side if the wall lands on the wrong side.",
};

const CLIENT_HELP: Record<string, { summary?: string; params: Record<string, string> }> = {
  extrude: { params: THIN_HELP },
  // Each section becomes a wall; closed ones loft hollow (all sections closed, or all open).
  loft: { params: THIN_HELP },
  sweep: {
    params: {
      ...THIN_HELP,
      twist: "Turns the profile about the path by this much in all, evenly along its length (positive turns right-handed about the path's direction). Needs Keep profile orientation off.",
      scale: "The profile's size at the end of the path, as a factor (2 doubles it, 0.5 halves it), growing evenly along the way about the point where the path meets the profile.",
    },
  },
  revolve: {
    params: {
      ...THIN_HELP,
      end: "Blind: turn by Angle (Symmetric splits it about the profile). Full: a whole turn. Two directions: Angle one way, Angle 2 the other. Up to: turn until a face, plane, edge, vertex or sketch point, the right-hand way about the axis.",
      angle2: "How far it turns the other way; the two add up to at most 360°.",
      up_to: "Where the revolve stops: a plane or face through the axis stops on it, anything else at its centre or point.",
    },
  },
  mate: {
    summary: "Place a part against another the way an assembly mate does: pick a face, edge or point on the part that stays, then on the part that moves.",
    params: {
      type: "The same mate types as the Assembly tab. What a type leaves free (a hinge's turn, a slider's travel) stays where the part already is; Turn and Slide move it from there.",
      first: "A face, edge (a hole's rim), vertex, plane or sketch point on the part that stays put. Points light up on the face under the cursor (its centre, hole centres, edge midpoints, corners): click near one to mate there. Pick a plane to place the part against the origin.",
      second: "A face, edge or vertex on the part that moves, snapping to its points the same way. Two faces meet face to face.",
      third: "The other face on the part that stays: the moving part is centred between the two.",
      flip: "Turns the moving part over.",
      offset: "Gap along the first pick's axis (a face's normal).",
      angle: "Rotation about the first pick's axis; for an Angle mate, the angle between the two axes.",
      turn: "Turns the part about the mate's axis from where it lands.",
      slide: "Moves the part along the mate's free direction from where it lands.",
    },
  },
  fillet: {
    params: {
      type: "Constant: one radius along every edge. Variable: the radius changes along each edge, from Radius at its start to End radius at its end, through any radii along the edge in between.",
      radius: "The fillet's radius; with a variable fillet, the radius where each edge starts (the labels on the model show which end).",
      radius2: "The radius where each edge ends.",
      radii: "Optional radii between the ends, as position: radius pairs separated by semicolons, e.g. 0.25: 3 mm; 0.5: 4 mm. Position runs from 0 at the start to 1 at the end. A chain of tangent edges counts as one edge.",
      flip: "Starts each edge from its other end: Radius and End radius swap ends.",
    },
  },
  chamfer: {
    params: {
      type: "Equal distance: the same setback on both faces. Two distances: Distance on one face, Distance 2 on the other. Distance and angle: Distance on one face, and the chamfer meets that face at Angle.",
      distance: "How far the chamfer cuts back along the face. With two distances, or a distance and an angle, it is measured on the first face: the face you picked when you pick a face to chamfer all its edges. Flip swaps the faces.",
      distance2: "How far the chamfer cuts back along the other face.",
      angle: "The angle between the chamfer and the face that takes Distance: 45 deg gives equal setbacks, a smaller angle cuts back less along the other face.",
      flip: "Swaps which face takes the first distance.",
    },
  },
  plane: {
    params: {
      method: "Offset from a plane, at an angle through an edge, tangent to a curved face, midway between two planes, through three points, through a point and a line, through a point parallel to a plane, or through a point normal to an axis.",
      face: "A curved face (cylinder, cone, sphere, torus or freeform surface) the plane sits tangent to.",
      angle: "Offset: rotation about the plane's X. Angled: hinge angle around the axis. Tangent: rotation around the curved face's axis from the reference plane.",
      tangent_point: "Optional vertex or sketch point to place the tangency through instead of aligning to the reference plane.",
    },
  },
};

let cache: FeatureDef[] | null = null;
export function catalog(): FeatureDef[] {
  cache ??= local.featureCatalog<FeatureDef[]>().map((d) => {
    const h = CLIENT_HELP[d.kind];
    if (!h) return d;
    return { ...d, summary: h.summary ?? d.summary, params: d.params.map((p) => (h.params[p.key] && !p.help ? { ...p, help: h.params[p.key] } : p)) };
  });
  return cache;
}
export const featureDef = (kind: string) => catalog().find((d) => d.kind === kind);

/**
 * The value a missing parameter stands for when an older parameter still
 * decides it: a hole saved with R8-A's `modeled_thread: true` builds modeled
 * (gc-features thread_model.rs), so the dialog must not show the catalogue's
 * "cosmetic" for it. Nothing is written until the field is changed.
 */
export function legacyValue(kind: string, key: string, params: Record<string, ParamValue>): ParamValue | undefined {
  const old = params.modeled_thread;
  if (kind === "hole" && key === "thread_representation" && old?.t === "bool" && old.v) return { t: "choice", v: "modeled" };
  return undefined;
}

export function isVisible(spec: ParamSpec, params: Record<string, ParamValue>, def: FeatureDef): boolean {
  if (!spec.visible_when) return true;
  const [key, values] = spec.visible_when;
  const other = def.params.find((p) => p.key === key);
  const v = params[key] ?? other?.default;
  if (!v) return false;
  const s = v.t === "bool" ? String(v.v) : String(v.v);
  return values.includes(s);
}

export const CATEGORY_ORDER = ["Sketch", "Solid", "Pattern", "Body", "Curve", "Weldment", "Reference", "Code", "Sheet metal", "Surface", "Insert"];
