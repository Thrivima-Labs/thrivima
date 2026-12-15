/**
 * Which bodies' GPU objects the viewport keeps when `bodies` changes. A body
 * keeps its mesh, edges, materials and highlights when its geometry is the
 * same: the very same arrays (a moved assembly instance, a body serverRegen
 * merged back by reference), or the same server content hash (the same body
 * decoded again, e.g. after a full refetch). Everything else is built again.
 */
import type { ViewBody } from "./types";

export const sameGeometry = (a: ViewBody, b: ViewBody): boolean =>
  (!!a.hash && a.hash === b.hash)
  || (a.positions === b.positions && a.indices === b.indices && a.normals === b.normals && a.edges === b.edges && a.faces === b.faces);

/** Same placement: the same matrix array, none on either, or equal values. */
export function samePlacement(a: Float32Array | undefined, b: Float32Array | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export interface BodyPlan {
  /** New bodies whose objects stay (by id). */
  keep: ViewBody[];
  /** New bodies to build. */
  make: ViewBody[];
  /** Ids whose objects go: gone, or their geometry changed. */
  drop: string[];
  /**
   * Whether anything that the contact shadow and the occlusion are drawn from
   * changed: a body built, gone or moved. False for a rebuild in which every
   * body came back unchanged (the echo of an edit, a rename), so they keep
   * what they drew. Casters that change style only are styleBodies' to catch.
   */
  sceneChanged: boolean;
}

export function planBodies(old: ReadonlyMap<string, { body: ViewBody }>, next: readonly ViewBody[]): BodyPlan {
  const keep: ViewBody[] = [];
  const make: ViewBody[] = [];
  const seen = new Set<string>();
  let moved = false;
  for (const b of next) {
    const o = old.get(b.id);
    // A repeated id builds again, as before: one map entry per id.
    if (o && !seen.has(b.id) && sameGeometry(o.body, b)) {
      keep.push(b);
      if (!samePlacement(o.body.matrix, b.matrix) || !!o.body.ghost !== !!b.ghost) moved = true;
    } else make.push(b);
    seen.add(b.id);
  }
  const kept = new Set(keep.map((b) => b.id));
  const drop = [...old.keys()].filter((id) => !kept.has(id));
  return { keep, make, drop, sceneChanged: moved || make.length > 0 || drop.length > 0 };
}
