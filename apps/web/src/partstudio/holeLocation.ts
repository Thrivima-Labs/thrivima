/**
 * Hole Locations: a click on a planar face becomes a fixed sketch point, so
 * the Hole tool does not need a sketch drawn first.
 */
import * as THREE from "three";
import type { Feature, Op } from "../doc/types";
import { nextId, toPlane, type Frame, type Sketch } from "./sketch/sketchModel";

/** Reuse a point already this close, mm, instead of stacking two holes. */
export const HOLE_POINT_SNAP_MM = 0.5;

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/** Sketch-plane coordinates of a world point, millimetres. */
export function worldToSketch(frame: Frame, world: readonly [number, number, number]): [number, number] {
  return toPlane(frame, new THREE.Vector3(world[0], world[1], world[2]));
}

/**
 * A free point at `(x, y)` so it can still be dragged on the face, or the
 * existing point when the click lands on one. `created` is false when the
 * location was already marked.
 */
export function addFixedPoint(sketch: Sketch, x: number, y: number, snapMm = HOLE_POINT_SNAP_MM): {
  sketch: Sketch;
  pointId: string;
  created: boolean;
} {
  const px = round3(x);
  const py = round3(y);
  const hit = sketch.points.find((p) => Math.hypot(p.x - px, p.y - py) <= snapMm);
  if (hit) return { sketch, pointId: hit.id, created: false };
  const id = nextId(sketch, "h");
  return {
    sketch: {
      ...sketch,
      points: [...sketch.points, { id, x: px, y: py }],
    },
    pointId: id,
    created: true,
  };
}

/** `spoint:<sketch>:<id>` → its sketch and point, or null. */
export function parseSketchPointRef(ref: string): { sketchId: string; pointId: string } | null {
  if (!ref.startsWith("spoint:")) return null;
  const i = ref.indexOf(":", 7);
  if (i < 0) return null;
  const sketchId = ref.slice(7, i);
  const pointId = ref.slice(i + 1);
  if (!sketchId || !pointId) return null;
  return { sketchId, pointId };
}

/** The plane or face a sketch sits on. */
export function sketchPlaneRef(f: Feature): string | null {
  const p = f.params.plane;
  return p?.t === "refs" ? p.v[0] ?? null : null;
}

/** Puts location sketches on the document before the Hole feature itself. */
export function withCompanionFeatures(op: Op | null, tab: string, companions: readonly Feature[]): Op | null {
  if (!companions.length) return op;
  const extras: Op[] = companions.map((feature) => ({ op: "add_feature", tab, feature }));
  if (!op) return extras.length === 1 ? extras[0]! : { op: "batch", ops: extras };
  return { op: "batch", ops: [...extras, ...(op.op === "batch" ? op.ops : [op])] };
}
