/**
 * Curves of curve features (3D sketch, helix and spiral, composite curve) in
 * the Component view (R6). The kernel sends them as polylines named
 * `curve:<feature>:<entity>`; they are drawn as one edges-only body, so the
 * viewport picks them as edges and the Sweep, Pipe and Frame path fields take
 * them like model edges.
 */
import type { ViewBody } from "../../viewport/types";
import type { RegenResult } from "../regen";

/** Id of the edges-only body that carries every curve. Never a part. */
export const CURVES_BODY = "__curves";

const EMPTY_F = new Float32Array(0);
const EMPTY_U = new Uint32Array(0);

/** The curves of `result` as one drawable, pickable body, or null when there are none (or all are hidden). */
export function curvesBody(result: Pick<RegenResult, "curves"> | null | undefined, hiddenFeatures?: ReadonlySet<string>): ViewBody | null {
  const curves = (result?.curves ?? []).filter((c) => !hiddenFeatures?.has(c.feature));
  if (!curves.length) return null;
  return {
    id: CURVES_BODY,
    name: "Curves",
    positions: EMPTY_F,
    indices: EMPTY_U,
    edges: curves.map((c) => ({ ref: c.ref, points: c.points })),
    kind: "mesh",
  };
}

/** `curve:<feature>[:<entity>]` split into its parts, or null for another ref. */
export function parseCurveRef(ref: string): { feature: string; entity: string | null } | null {
  const m = /^curve:([^:]+)(?::(.+))?$/.exec(ref);
  return m ? { feature: m[1], entity: m[2] ?? null } : null;
}

/** What a curve chip says: "Helix 1", "3D sketch 1 · l2", "3D sketch 1 · bend l1–l2". */
export function describeCurve(ref: string, featureName: (id: string) => string | undefined): string | null {
  const c = parseCurveRef(ref);
  if (!c) return null;
  const name = featureName(c.feature) ?? "Curve";
  if (!c.entity || c.entity === "helix" || c.entity === "path") return name;
  if (c.entity.includes("~")) return `${name} · bend ${c.entity.replace("~", "–")}`;
  if (/^(start|end)$/.test(c.entity.split(":").pop() ?? "")) {
    const [ent, end] = c.entity.split(":");
    return `${name} · ${ent} ${end}`;
  }
  return `${name} · ${c.entity}`;
}

/** Total length of a curve polyline (mm), for chips and the status bar. */
export function polylineLength(points: Float32Array): number {
  let len = 0;
  for (let i = 3; i + 2 < points.length; i += 3) {
    len += Math.hypot(points[i] - points[i - 3], points[i + 1] - points[i - 2], points[i + 2] - points[i - 1]);
  }
  return len;
}
