/**
 * B-rep vertices of a body for the view: the naming lives in ai-core
 * (vertexNames.ts) so the assistants' tools name a corner as a click does;
 * this adds what only the view needs (a ref's point, screen nearness).
 */
import { bodyVertices, type BodyVertex } from "@graphicad/ai-core/src/vertexNames";

export { bodyVertices, facesOfEdgeRef, type BodyVertex } from "@graphicad/ai-core/src/vertexNames";

/** The point (body space) of a vertex ref among these edges, or null. */
export function vertexPoint(edges: readonly { ref: string; points?: ArrayLike<number> }[] | undefined, ref: string): [number, number, number] | null {
  if (!ref.startsWith("vertex:") && !ref.includes("/vertex:")) return null;
  return bodyVertices(edges).find((v) => v.ref === ref)?.point ?? null;
}

/** Vertices projected for picking: screen distance of each from a point, nearest first, within `radiusPx`. */
export function nearestOnScreen(
  vertices: readonly BodyVertex[],
  toScreen: (p: readonly [number, number, number]) => { x: number; y: number; visible: boolean },
  px: number,
  py: number,
  radiusPx: number,
): { vertex: BodyVertex; distPx: number }[] {
  const out: { vertex: BodyVertex; distPx: number }[] = [];
  for (const v of vertices) {
    const s = toScreen(v.point);
    if (!s.visible) continue;
    const d = Math.hypot(s.x - px, s.y - py);
    if (d <= radiusPx) out.push({ vertex: v, distPx: d });
  }
  return out.sort((a, b) => a.distPx - b.distPx);
}
