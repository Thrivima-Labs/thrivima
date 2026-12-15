/**
 * The status bar's readout for the thing under the pointer (arm report
 * F14), the same whether or not a feature dialog is open: a face's area, an
 * edge's length and direction (or diameter), a vertex's position, a sketch
 * region's area, a sketch line's length and angle, a circle's diameter, an
 * arc's radius. It keeps naming the pre-highlighted entity while a feature
 * dialog is open, since that is when a pick needs checking.
 *
 * Mesh numbers come from quick measure (measure.ts); sketch numbers from the
 * sketch JSON and its regions, in millimetres like the kernel's.
 */
import { formatLength, type LengthUnit } from "../ui/format";
import { formatArea, locate, type Readout } from "./measure";
import type { RegenBody } from "./regen";
import type { Region, Sketch } from "./sketch/sketchModel";

/** Refs the status bar can read out on hover. */
const READABLE = /^(face|edge|vertex|body|plane|region|sline|spoint):/;

/**
 * What the status bar describes while a feature dialog is open: what a
 * click would put in the active field, else whatever the pointer is over.
 */
export function dialogHoverRef(fieldHover: string | null, rawHover: string | null): string | null {
  if (fieldHover && READABLE.test(fieldHover)) return fieldHover;
  return rawHover && READABLE.test(rawHover) ? rawHover : null;
}

/** A sketch ref the status bar reads out ("region:", "sline:", "spoint:"), or null. */
export function sketchHoverRef(ref: string | null): string | null {
  return ref && /^(region|sline|spoint):/.test(ref) ? ref : null;
}

export interface SketchSources {
  regionsOf(sketchId: string): readonly Region[] | undefined;
  sketchOf(sketchId: string): Sketch | null;
}

const angleText = (deg: number) => `${formatLength(deg).replace(/ mm$/, "")}°`;

/** Readouts for a region, curve or point of a sketch; null when the ref names nothing. */
export function sketchReadouts(ref: string, src: SketchSources, units: LengthUnit): Readout[] | null {
  const m = /^(region|sline|spoint):([^:]+):(.+)$/.exec(ref);
  if (!m) return null;
  const [, kind, sketchId, id] = m;
  const L = (mm: number) => formatLength(mm, units);
  if (kind === "region") {
    const r = src.regionsOf(sketchId)?.find((x) => x.id === id);
    return r ? [{ label: "Area", value: formatArea(Math.abs(r.area), units) }] : null;
  }
  const s = src.sketchOf(sketchId);
  if (!s) return null;
  const P = new Map(s.points.map((p) => [p.id, p] as const));
  if (kind === "spoint") {
    const p = P.get(id);
    return p ? [{ label: "X", value: L(p.x) }, { label: "Y", value: L(p.y) }] : null;
  }
  const e = s.entities.find((x) => x.id === id);
  if (!e) return null;
  switch (e.type) {
    case "line": {
      const a = P.get(e.p1), b = P.get(e.p2);
      if (!a || !b) return null;
      const deg = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
      // A line's angle from the sketch's +x, folded to [0, 180): direction without a sense.
      const folded = ((deg % 180) + 180) % 180;
      return [{ label: "Length", value: L(Math.hypot(b.x - a.x, b.y - a.y)) }, { label: "Angle", value: angleText(folded) }];
    }
    case "circle":
      return [{ label: "Diameter", value: L(Math.abs(e.r) * 2) }];
    case "arc": {
      const c = P.get(e.center), a = P.get(e.start), b = P.get(e.end);
      if (!c || !a || !b) return null;
      const r = Math.hypot(a.x - c.x, a.y - c.y);
      let sweep = Math.atan2(b.y - c.y, b.x - c.x) - Math.atan2(a.y - c.y, a.x - c.x);
      if (sweep <= 0) sweep += Math.PI * 2;
      return [{ label: "Radius", value: L(r) }, { label: "Length", value: L(r * sweep) }];
    }
    case "ellipse":
    case "elliptical_arc": {
      const c = P.get(e.center), a = P.get(e.major);
      if (!c || !a) return null;
      const R = Math.hypot(a.x - c.x, a.y - c.y);
      return [{ label: "Major radius", value: L(R) }, { label: "Minor radius", value: L(R * Math.abs(e.ratio)) }];
    }
    default:
      return null;
  }
}

/** "X axis" for an axis-aligned direction (either sense), else its unit components. */
export function directionText(d: readonly [number, number, number]): string {
  const n = Math.hypot(d[0], d[1], d[2]);
  if (!(n > 1e-12)) return "—";
  const u = d.map((v) => v / n);
  for (let i = 0; i < 3; i++) {
    if (Math.abs(Math.abs(u[i]) - 1) < 1e-6) return `${"XYZ"[i]} axis`;
  }
  const f = (v: number) => (Math.abs(v) < 5e-4 ? "0" : v.toFixed(3).replace(/0+$/, "").replace(/\.$/, ""));
  return `(${u.map(f).join(", ")})`;
}

/**
 * The direction of a straight model edge in world space, or null (a curved
 * edge, an unknown ref). From the edge polyline the body already carries.
 */
export function edgeDirection(ref: string, bodies: readonly RegenBody[]): [number, number, number] | null {
  if (!ref.startsWith("edge:")) return null;
  const at = locate(ref, bodies);
  const pts = at?.edge?.points;
  if (!at || !pts || pts.length < 6) return null;
  const n = pts.length / 3;
  const a = [pts[0], pts[1], pts[2]], b = [pts[(n - 1) * 3], pts[(n - 1) * 3 + 1], pts[(n - 1) * 3 + 2]];
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const len = Math.hypot(d[0], d[1], d[2]);
  if (!(len > 1e-9)) return null;
  // Straight only: every sample on the chord.
  for (let i = 1; i < n - 1; i++) {
    const w = [pts[i * 3] - a[0], pts[i * 3 + 1] - a[1], pts[i * 3 + 2] - a[2]];
    const cx = w[1] * d[2] - w[2] * d[1], cy = w[2] * d[0] - w[0] * d[2], cz = w[0] * d[1] - w[1] * d[0];
    if (Math.hypot(cx, cy, cz) / len > Math.max(1e-4, len * 1e-5)) return null;
  }
  const m = at.body.matrix;
  const r = m && m.length >= 16 ? [m[0] * d[0] + m[4] * d[1] + m[8] * d[2], m[1] * d[0] + m[5] * d[1] + m[9] * d[2], m[2] * d[0] + m[6] * d[1] + m[10] * d[2]] : d;
  return [r[0], r[1], r[2]];
}

/**
 * The status bar's readouts for one ref: quick measure's (`measured`) with a
 * straight edge's direction added, or the sketch's own numbers.
 */
export function hoverReadouts(ref: string, measured: readonly Readout[] | undefined, bodies: readonly RegenBody[], sketches: SketchSources, units: LengthUnit): Readout[] {
  const sk = sketchHoverRef(ref);
  if (sk) return sketchReadouts(sk, sketches, units) ?? [];
  const out = [...(measured ?? [])];
  const d = edgeDirection(ref, bodies);
  if (d && !out.some((r) => r.label === "Direction")) out.push({ label: "Direction", value: directionText(d) });
  return out;
}
