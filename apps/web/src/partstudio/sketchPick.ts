/**
 * Picking sketch entities (regions, points, lines) of the sketches shown in
 * the model, by depth (PS-3). The viewport's naive picking (C1, before S1's
 * unified picking) only hits meshes, so the Component asks here what lies
 * under the cursor on each sketch plane and keeps the nearest, then compares
 * it with the mesh hit: a region under the solid is never picked.
 */
import * as THREE from "three";
import type { SketchLayer } from "../viewport/sketch/SketchLayer";
import type { SketchPick } from "./references";
import { toPlane } from "./sketch/sketchModel";

export interface PickableSketch {
  /** The sketch feature's id. */
  id: string;
  layer: SketchLayer;
  /** Ids of the sketch's points and curves, so a region pick can look past them. */
  entityIds: ReadonlySet<string>;
  pointIds: ReadonlySet<string>;
}

export interface SketchCandidate {
  ref: string;
  /** Distance from the ray origin, comparable with a viewport hit's `depth`. */
  depth: number;
}

const PREFIX: Record<SketchPick, string> = { region: "region", point: "spoint", line: "sline" };

/** The nearest `what` under the client point across `sketches`, or null. */
export function pickSketchAt(
  sketches: Iterable<PickableSketch>,
  camera: THREE.Camera,
  dom: HTMLElement,
  at: { x: number; y: number },
  what: SketchPick,
): SketchCandidate | null {
  const rect = dom.getBoundingClientRect();
  if (rect.width < 1 || rect.height < 1) return null;
  const ray = new THREE.Raycaster();
  // The same ray the viewport casts, so depths compare.
  ray.setFromCamera(new THREE.Vector2(((at.x - rect.left) / rect.width) * 2 - 1, -((at.y - rect.top) / rect.height) * 2 + 1), camera);
  const plane = new THREE.Plane();
  const hit = new THREE.Vector3();
  let best: SketchCandidate | null = null;
  for (const s of sketches) {
    const f = s.layer.frame;
    plane.setFromNormalAndCoplanarPoint(new THREE.Vector3(...f.n), new THREE.Vector3(...f.origin));
    if (!ray.ray.intersectPlane(plane, hit)) continue;
    const depth = ray.ray.origin.distanceTo(hit);
    if (best && depth >= best.depth) continue;
    const pt = toPlane(f, hit);
    // Regions look past the curves that bound them; lines look past points.
    const h =
      what === "region" ? s.layer.hitTest(pt, { regions: true, exclude: new Set([...s.pointIds, ...s.entityIds]) })
      : what === "line" ? s.layer.hitTest(pt, { exclude: new Set(s.pointIds) })
      : s.layer.hitTest(pt);
    const kind = what === "region" ? "region" : what === "point" ? "point" : "entity";
    if (h && h.kind === kind) best = { ref: `${PREFIX[what]}:${s.id}:${h.id}`, depth };
  }
  return best;
}
