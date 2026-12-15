/**
 * Mate in the Component: snap points while a pick is made, and the triads
 * that show where each pick's connector is. The kernel takes refs, not
 * points, so a snap is the ref whose connector sits there (ai-core
 * matePoints.ts, gc-features regen/mate.rs): a hole's rim for its centre,
 * an edge for its middle, a vertex for the corner. Pure, tested without WebGL.
 */
import { connectorAt, connectorX, facePoints, faceRefsOf, MATE_POINT_LABEL, nearestPoint, type MateEdge, type MateFace, type MatePoint } from "@graphicad/ai-core/src/matePoints";
import { collectMateTriads, type ConnectorFrame, type TriadDraw } from "../tabs/mateFrame";

type V3 = [number, number, number];

export interface SnapBody {
  id: string;
  faceInfo: readonly MateFace[];
  edges?: readonly MateEdge[];
  /** A drag in progress: its points are not where its faces are drawn. */
  matrix?: unknown;
  ghost?: boolean;
}

export interface MateSnap {
  /** Every point of the face under the cursor. */
  points: MatePoint[];
  /** What a click takes, and where its connector will be. */
  pick: MatePoint | null;
}

/** How near (CSS px) the cursor must come to a point for a click to take it instead of the face. */
export const SNAP_PX = 20;

const NO_EDGES: readonly MateEdge[] = [];

function bodyWith(bodies: readonly SnapBody[], ref: string): SnapBody | null {
  const faces = faceRefsOf(ref);
  // Curves and in-context ghosts ride in the same lists without faces of their own.
  return bodies.find((b) => !b.matrix && !b.ghost && faces.some((f) => b.faceInfo?.some((x) => x.ref === f))) ?? null;
}

/**
 * The snap points under a hover or click. On a face, the nearest point within
 * `radiusPx` is what a click takes; farther from all of them, the face itself
 * (its centre or axis, as before snapping). On an edge or a vertex the view
 * already picked, that pick stays, shown where its connector will be.
 */
export function mateSnapAt(
  bodies: readonly SnapBody[],
  hit: { ref: string; kind: string } | null,
  project: (p: V3) => { x: number; y: number; visible: boolean },
  at: { x: number; y: number } | null,
  radiusPx = SNAP_PX,
): MateSnap | null {
  if (!hit || (hit.kind !== "face" && hit.kind !== "edge" && hit.kind !== "vertex")) return null;
  const body = bodyWith(bodies, hit.ref);
  if (!body) return null;
  const edges = body.edges ?? NO_EDGES;
  // An edge or corner is on several faces: the planar one reads best (its corners and midpoints are where the eye is).
  const onFaces = faceRefsOf(hit.ref).map((r) => body.faceInfo.find((f) => f.ref === r)).filter((f): f is MateFace => !!f);
  const face = onFaces.find((f) => f.type === "plane") ?? onFaces[0];
  if (!face) return null;
  const points = facePoints(face.ref, body.faceInfo, edges);
  if (hit.kind !== "face") {
    const c = connectorAt(hit.ref, body.faceInfo, edges);
    return { points, pick: c ? { ...c, ref: hit.ref } : null };
  }
  const near = at ? nearestPoint(points, project, at, radiusPx) : null;
  return { points, pick: near ?? points.find((p) => p.ref === hit.ref) ?? null };
}

/** Same points and same pick: hover fires on every pointer move, and the Component re-renders only on a change. */
export function sameSnap(a: MateSnap | null, b: MateSnap | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.pick?.ref !== b.pick?.ref || a.points.length !== b.points.length) return false;
  return a.points.every((p, i) => p.ref === b.points[i].ref);
}

/** A connector frame by the kernel's axes, for a triad. */
export const frameAt = (at: readonly number[], dir: readonly number[]): ConnectorFrame => ({ origin: [at[0], at[1], at[2]], x: connectorX(dir), z: [dir[0], dir[1], dir[2]] });

export interface MatePick {
  /** "first", "second" or "third": the field it fills. */
  key: string;
  /** The field's label ("Stays", "Moves"). */
  label: string;
  ref: string;
}

/**
 * Triads for an open Mate dialog. Before it is placed, each pick where its
 * connector is on the parts as they stand (`planes` for origin planes and
 * Plane features). Once the preview has placed the part (`placed`, the
 * rebuild's `connectors`), the two connectors where they ended up: one joint
 * when they meet.
 */
export function mateDialogTriads(
  picks: readonly MatePick[],
  bodies: readonly SnapBody[],
  planes: Readonly<Record<string, { origin: readonly number[]; n: readonly number[] }>> | undefined,
  placed: { name: string; connectors: unknown } | null,
): TriadDraw[] {
  const pair = placed && Array.isArray(placed.connectors) ? placed.connectors.map(asFrame) : [];
  if (pair.length >= 2 && pair[0] && pair[1]) return collectMateTriads({ mates: [{ id: "mate", name: placed!.name, a: pair[0], b: pair[1] }] });
  const pending = picks.flatMap((p) => {
    let frame: ConnectorFrame | null = null;
    let what = "";
    // Faces have frames in `planes` too; only origin planes and Plane features are taken as planes.
    const plane = /^(plane|feature):/.test(p.ref) ? planes?.[p.ref] : undefined;
    if (plane) {
      frame = frameAt(plane.origin, plane.n);
      what = "Plane";
    } else {
      const body = bodyWith(bodies, p.ref);
      const c = body ? connectorAt(p.ref, body.faceInfo, body.edges ?? NO_EDGES) : null;
      if (c) {
        frame = frameAt(c.at, c.dir);
        what = MATE_POINT_LABEL[c.kind];
      }
    }
    return frame ? [{ id: p.key, frame, role: p.key === "second" ? ("b" as const) : ("a" as const), label: `${p.label} · ${what}` }] : [];
  });
  return collectMateTriads({ mates: [], pending });
}

function asFrame(c: unknown): ConnectorFrame | null {
  const o = c as { origin?: unknown; z?: unknown } | null;
  const ok = (v: unknown): v is number[] => Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === "number" && Number.isFinite(n));
  return o && ok(o.origin) && ok(o.z) ? frameAt(o.origin, o.z) : null;
}
