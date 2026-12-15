/**
 * Defaults that follow the picks (plan §4.6 item 13, PS-17): an Extrude
 * whose profile sits on a face of a part adds to that part, instead of
 * making a separate body. The Operation follows the first profile until the
 * user sets it themselves, and "Extrude cut" (Remove, Through all) is never
 * overridden.
 *
 * A profile on a plane that a part already reaches (a boss sketched on Top
 * under a plate) adds too: New there made a silent "Part 2" in a quarter of
 * an independent workbook run's exercises. A face sketch extruded into its
 * own part (Opposite direction) removes.
 */
import type { ParamValue } from "../doc/types";
import type { Draft } from "./draft";
import { segPoints } from "./refDetail";
import type { Frame, Region, Seg } from "./sketch/sketchModel";

/** Where a sketch lies: its plane ref ("plane:top", "face:ex.end", "feature:p1"). */
export type SketchPlaneOf = (sketchId: string) => string | null;
/** Whether the profiles, swept as the params say, reach a part already there. */
export type ReachesBody = (params: Record<string, ParamValue>) => boolean;

const refs = (v: ParamValue | undefined) => (v?.t === "refs" ? v.v : []);
const op = (p: Record<string, ParamValue>) => (p.operation?.t === "choice" ? p.operation.v : "new");

/** What Operation the picks suggest: Add on a part's face or where a part is reached, Remove into a face's own part, else New. */
export function suggestedOperation(params: Record<string, ParamValue>, planeOf: SketchPlaneOf, reaches?: ReachesBody): "new" | "add" | "remove" {
  const first = refs(params.profiles)[0];
  if (!first) return "new";
  const intoPart = params.flip?.t === "bool" && params.flip.v && params.end?.t === "choice" && params.end.v !== "symmetric";
  if (first.startsWith("face:")) return intoPart ? "remove" : "add";
  const m = /^region:([^:]+):/.exec(first);
  if (m && planeOf(m[1])?.startsWith("face:")) return intoPart ? "remove" : "add";
  return reaches?.(params) ? "add" : "new";
}

/** `next` with its Operation following the picks, when the user has not chosen one. */
export function withPickDefaults(prev: Draft | null, next: Draft, planeOf: SketchPlaneOf, reaches?: ReachesBody): Draft {
  if (next.kind !== "extrude" || !next.isNew) return next;
  const auto = (p: Record<string, ParamValue>) => suggestedOperation(p, planeOf, reaches);
  // Still on what the picks suggested (or the default): the user hasn't chosen.
  const untouched = prev ? op(prev.params) === auto(prev.params) && op(next.params) === op(prev.params) : op(next.params) === "new";
  const want = auto(next.params);
  if (!untouched || op(next.params) === want) return next;
  return { ...next, params: { ...next.params, operation: { t: "choice", v: want } } };
}

// ------------------------------------------------------------------ does a part reach the profile?

export interface Box3 {
  min: [number, number, number];
  max: [number, number, number];
}

const boxCache = new WeakMap<Float32Array, Box3>();
/** A mesh's bounds (cached per positions array: bodies are immutable once decoded). */
export function meshBox(positions: Float32Array): Box3 | null {
  if (positions.length < 3) return null;
  const hit = boxCache.get(positions);
  if (hit) return hit;
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i + 2 < positions.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = positions[i + k];
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
  }
  const box = { min, max };
  boxCache.set(positions, box);
  return box;
}

function outlinePoints(segs: readonly Seg[]): [number, number][] {
  return segs.flatMap((g): [number, number][] => {
    if (g.type !== "ellipse") return segPoints(g);
    const [mx, my] = g.major;
    const minor: [number, number] = [-my * g.ratio, mx * g.ratio];
    return [g.a, g.b, [g.center[0] + mx, g.center[1] + my], [g.center[0] - mx, g.center[1] - my], [g.center[0] + minor[0], g.center[1] + minor[1]], [g.center[0] - minor[0], g.center[1] - minor[1]]];
  });
}

/** Far enough to stand for Through all and Up to face in a bounds test. */
const FAR = 1e6;

/**
 * The bounds a region sweeps: its outline on `frame`, moved `from`…`to` along the frame normal.
 */
export function sweptBox(region: Pick<Region, "outer">, frame: Frame, from: number, to: number): Box3 | null {
  const pts = outlinePoints(region.outer.segs);
  if (!pts.length) return null;
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const [u, v] of pts) {
    for (const t of [from, to]) {
      for (let k = 0; k < 3; k++) {
        const w = frame.origin[k] + u * frame.x[k] + v * frame.y[k] + t * frame.n[k];
        if (w < min[k]) min[k] = w;
        if (w > max[k]) max[k] = w;
      }
    }
  }
  return { min, max };
}

/** Whether two boxes overlap or touch (within `tol`). */
export function boxesMeet(a: Box3, b: Box3, tol = 1e-3): boolean {
  for (let k = 0; k < 3; k++) if (a.min[k] > b.max[k] + tol || b.min[k] > a.max[k] + tol) return false;
  return true;
}

/** Where along the normal an extrude's profile sweeps, from its end type, depth and direction. */
export function sweepRange(params: Record<string, ParamValue>, depth: number | null): [number, number] {
  const end = params.end?.t === "choice" ? params.end.v : "blind";
  const flip = params.flip?.t === "bool" && params.flip.v;
  const d = end === "blind" || end === "symmetric" ? Math.max(0, depth ?? 10) : FAR;
  if (end === "symmetric") return [-d / 2, d / 2];
  return flip ? [-d, 0] : [0, d];
}

/**
 * A ReachesBody for regions: true when any picked region, swept as the params say, meets the bounds of a
 * part on screen. Bounds, not exact geometry: a profile inside a part's box but clear of its material is
 * rare in practice, and Add then still makes the solid (in that part).
 */
export function regionsReachBodies(
  regionOf: (ref: string) => { region: Pick<Region, "outer">; frame: Frame } | null,
  bodies: readonly { positions: Float32Array }[],
  depthOf: (params: Record<string, ParamValue>) => number | null,
): ReachesBody {
  return (params) => {
    const boxes = bodies.map((b) => meshBox(b.positions)).filter((b): b is Box3 => !!b);
    if (!boxes.length) return false;
    const [from, to] = sweepRange(params, depthOf(params));
    return refs(params.profiles).some((ref) => {
      const r = regionOf(ref);
      const swept = r && sweptBox(r.region, r.frame, from, to);
      return !!swept && boxes.some((b) => boxesMeet(swept, b));
    });
  };
}
