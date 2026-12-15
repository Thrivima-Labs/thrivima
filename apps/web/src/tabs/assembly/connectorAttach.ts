/**
 * Connectors attached to geometry (F22, gap #2). A connector made by
 * picking a face or edge remembers what it was made from: the face or edge
 * ref, where on it the connector snapped (centre, an edge's midpoint, a
 * corner, a circle's centre) and whether its Z was reversed. Each time the
 * part regenerates (a dimension, a variable, a configuration), the connector
 * is found again on the new geometry, so a longer upper arm carries its elbow
 * joint with it. The numbers stored with the connector stay as the last
 * position found and are what a part that has lost the face falls back to.
 *
 * Connectors attach to faces, edges and hole axes.
 *
 * Schema (additive; gc-assembly `ConnectorAttach`):
 *   connector.attach = { ref: "face:…" | "edge:…", snap?: "center"|"edge"|"vertex"|"circle", edge?: "edge:…", end?: 0|1, flip?: true, offset?: [x,y,z], x?: [x,y,z] }
 * A bare `connector.ref` (written by the MCP tools) without `attach` is
 * resolved with the default inference, its flip read from the stored Z.
 */
import type { RegenBody } from "../../partstudio/regen";
import { resolveAttach as sharedResolve } from "@graphicad/ai-core/src/connectorAttach";
import { snapAgain, type SnapKind } from "../mateFrame";
import { dot, type Connector, type Vec3 } from "./model";

export interface ConnectorAttach {
  ref: string;
  snap?: SnapKind;
  edge?: string;
  end?: 0 | 1;
  flip?: boolean;
  /** Along the connector's own X, Y, Z (mm), before the flip (the MCP's add_mate_connector offset). */
  offset?: Vec3;
  /** Reference direction for X in part coordinates (agents' mates, R5F-02). */
  x?: Vec3;
}

/** A connector as the document stores it, with what it is attached to. */
export type AttachedConnector = Connector & { attach?: ConnectorAttach; ref?: string };

export type Resolved = { frame: { origin: Vec3; x: Vec3; z: Vec3 }; state: "ok" } | { state: "lost" } | { state: "unattached" };

/**
 * The connector's frame on `body` as it is now. The resolver is shared with the agents' assembly tools
 * (@graphicad/ai-core connectorAttach.ts), so a connector an agent made lands where the app finds it (R5F-01/02/04).
 */
export function resolveAttach(c: AttachedConnector, body: Pick<RegenBody, "faceInfo" | "edges"> | undefined): Resolved {
  return sharedResolve(c, body) as Resolved;
}

/** Whether the found frame differs from the stored one by more than rounding. */
export function frameMoved(c: Connector, f: { origin: Vec3; x: Vec3; z: Vec3 }, eps = 1e-6): boolean {
  const d = (a: readonly number[], b: readonly number[]) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
  return d(c.origin, f.origin) > eps * 100 || d(c.x_axis, f.x) > eps || d(c.z_axis, f.z) > eps;
}

/**
 * The object to hand on for a connector resolved again: the previous one when nothing in it differs, so readers
 * keyed on identity do no work while parts stream in. The same frame is not enough to keep it: a document op
 * rebuilds every stored connector, and an object kept on its frame alone carries the old name and attachment.
 */
export function keepConnector<T extends AttachedConnector>(prev: T | undefined, next: T): T {
  return prev && prev !== next && JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
}

/**
 * The resolved connectors to write back: those whose frame left the stored one. Compared by value, never by
 * identity: every op gives the stored connectors new objects, so an identity test called all of them moved after
 * any edit, the write was itself an edit, and the assembly rewrote every connector until React stopped it.
 */
export function movedConnectors(resolved: Readonly<Record<string, AttachedConnector>>, stored: Readonly<Record<string, AttachedConnector>>): AttachedConnector[] {
  return Object.values(resolved).filter((c) => {
    const s = stored[c.id];
    return !!s && c !== s && frameMoved(s, { origin: c.origin, x: c.x_axis, z: c.z_axis });
  });
}

/** What a pick attaches to: a face with its snap, or an edge (`localRef` is the part's own ref, without the instance prefix). */
export function attachOf(localRef: string, snap: { snap?: SnapKind; edge?: string; end?: 0 | 1 } | undefined, flip: boolean): ConnectorAttach {
  const a: ConnectorAttach = { ref: localRef };
  if (!localRef.startsWith("edge:") && snap?.snap && snap.snap !== "center") a.snap = snap.snap;
  if (snap?.edge && a.snap) a.edge = snap.edge;
  if (snap?.end != null && a.snap === "vertex") a.end = snap.end;
  if (flip) a.flip = true;
  return a;
}

/**
 * A round part's main axis, for a joint picked from the part as a whole (a
 * servo horn in the Instances list): the cylindrical faces grouped by their
 * axis line, the group with the most area wins, and the connector sits on its
 * biggest face's centre so it stays attached to that face (F22).
 */
export function partAxis(body: Pick<RegenBody, "faceInfo">): { ref: string; frame: { origin: Vec3; x: Vec3; z: Vec3 } } | null {
  const round = body.faceInfo.filter((f) => (f.type === "cylinder" || f.type === "cone") && f.axis);
  if (!round.length) return null;
  const groups: { dir: Vec3; point: Vec3; area: number; best: (typeof round)[number] }[] = [];
  for (const f of round) {
    const d = norm3(f.axis!.dir);
    const p = f.axis!.origin as Vec3;
    const g = groups.find((x) => Math.abs(dot(x.dir, d)) > 0.999 && lineDistance(x.point, x.dir, p) < 0.05);
    const area = f.area ?? 0;
    if (g) {
      g.area += area;
      if (area > (g.best.area ?? 0)) g.best = f;
    } else groups.push({ dir: d, point: p, area, best: f });
  }
  groups.sort((a, b) => b.area - a.area);
  const f = groups[0].best;
  const s = snapAgain(f, [], "center");
  return s ? { ref: f.ref, frame: { origin: s.frame.origin as Vec3, x: s.frame.x as Vec3, z: s.frame.z as Vec3 } } : null;
}

function norm3(v: readonly number[]): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}
function lineDistance(p: Vec3, d: Vec3, q: readonly number[]): number {
  const v: Vec3 = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
  const t = dot(v, d);
  return Math.hypot(v[0] - d[0] * t, v[1] - d[1] * t, v[2] - d[2] * t);
}
