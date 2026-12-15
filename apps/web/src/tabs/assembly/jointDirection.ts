/**
 * Which way is positive for a joint (R5F-29). gc-assembly measures a joint
 * in connector A's frame, after the mate's flip: a rotation is B's turn
 * about A's +Z by the right-hand rule (counter-clockwise seen from the tip
 * of +Z), a translation is B's travel along A's +Z. The sense is shown the
 * way Fusion 360's joint glyph shows it: a curved
 * arrow round the axis for a turn and a straight arrow along it for a slide,
 * at the joint in the view, and the same sense in words beside the slider.
 */
import type { MateKind, Vec3 } from "./model";

export interface JointMotion {
  rotate: boolean;
  translate: boolean;
}

/** What a joint's positive direction moves, by mate kind; null for mates that are not joints. */
export function jointMotion(kind: MateKind): JointMotion | null {
  switch (kind) {
    case "revolute":
    case "pin_slot":
      return { rotate: true, translate: false };
    case "slider":
      return { rotate: false, translate: true };
    case "cylindrical":
      return { rotate: true, translate: true };
    default:
      return null;
  }
}

/** A connector frame in world space: origin and unit X and Z axes. */
export interface AxisFrame {
  origin: Vec3;
  x: Vec3;
  z: Vec3;
}

/** The frame a joint is measured in: A's connector, its Z reversed when the mate is flipped (a half-turn about X). */
export function measuredFrame(a: AxisFrame, flip: boolean): AxisFrame {
  return flip ? { origin: a.origin, x: a.x, z: [-a.z[0], -a.z[1], -a.z[2]] } : a;
}

/** What a marker in the view needs to draw a joint's positive direction. */
export interface JointArrowSpec extends JointMotion {
  frame: AxisFrame;
}

/** The arrow spec for a mate, or undefined when it is not a joint. */
export function jointArrow(kind: MateKind, a: AxisFrame, flip: boolean): JointArrowSpec | undefined {
  const motion = jointMotion(kind);
  return motion ? { ...motion, frame: measuredFrame(a, flip) } : undefined;
}

/**
 * The positive direction in words, for the joint's row and its slider's
 * description. `rotation` is what the slider drives (a cylindrical joint's
 * slider slides).
 */
export function directionText(rotation: boolean): { short: string; long: string } {
  return rotation
    ? { short: "+ turns counter-clockwise about Z", long: "Positive values turn the joint counter-clockwise about its Z axis, seen from the tip of the axis (right-hand rule). The curved arrow at the joint in the view shows it." }
    : { short: "+ slides along +Z", long: "Positive values slide the joint along its +Z axis. The straight arrow at the joint in the view shows it." };
}

/** Screen-space paths, relative to the projected origin. */
export interface ArrowPaths {
  /** The curved arrow's arc and head, for a rotation. */
  arc?: string;
  /** The straight arrow's shaft and head, for a translation. */
  line?: string;
}

type Project = (p: Vec3) => { x: number; y: number } | null;

const add = (a: Vec3, b: Vec3, k = 1): Vec3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const crossV = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const f = (v: number) => String(Math.round(v * 10) / 10);

/** Arc radius and straight-arrow reach in pixels; the marker button is 24 px across. */
export const ARROW_SIZE = { radius: 19, from: 15, to: 40, head: 5 };

/** Two wings back from `tip` against direction (dx, dy), 30° either side. */
function head(tip: { x: number; y: number }, dx: number, dy: number, size: number): string {
  const len = Math.hypot(dx, dy);
  if (len < 1e-9) return "";
  const ux = dx / len, uy = dy / len;
  const c = Math.cos(Math.PI / 6), s = Math.sin(Math.PI / 6);
  const w1 = { x: tip.x - size * (ux * c - uy * s), y: tip.y - size * (uy * c + ux * s) };
  const w2 = { x: tip.x - size * (ux * c + uy * s), y: tip.y - size * (uy * c - ux * s) };
  return `M${f(w1.x)} ${f(w1.y)}L${f(tip.x)} ${f(tip.y)}L${f(w2.x)} ${f(w2.y)}`;
}

/**
 * The arrows for a joint as the camera sees it, sized in pixels whatever the
 * zoom: a three-quarter arc about Z from +X towards +Y ending in a head (the
 * positive turn), and a shaft along +Z just past the marker (the positive
 * slide). Null when the origin is not on screen.
 */
export function jointArrowPaths(project: Project, spec: JointArrowSpec, size = ARROW_SIZE): ArrowPaths | null {
  const { origin, x, z } = spec.frame;
  const o = project(origin);
  if (!o) return null;
  const y = crossV(z, x);
  // Pixels per world unit at the joint: the longest projected axis, so a foreshortened one does not blow the size up.
  const px = (v: Vec3) => {
    const p = project(add(origin, v));
    return p ? Math.hypot(p.x - o.x, p.y - o.y) : 0;
  };
  const scale = Math.max(px(x), px(y), px(z));
  if (!(scale > 1e-9)) return null;
  const rel = (p: Vec3) => {
    const q = project(p);
    return q ? { x: q.x - o.x, y: q.y - o.y } : null;
  };
  const out: ArrowPaths = {};
  if (spec.rotate) {
    const r = size.radius / scale;
    const pts: { x: number; y: number }[] = [];
    // From 30° to 300°: a gap at the start so the head does not run into the tail.
    for (let deg = 30; deg <= 300; deg += 10) {
      const t = (deg * Math.PI) / 180;
      const q = rel(add(add(origin, x, r * Math.cos(t)), y, r * Math.sin(t)));
      if (q) pts.push(q);
    }
    if (pts.length > 2) {
      const [a, b] = [pts[pts.length - 2], pts[pts.length - 1]];
      out.arc = `M${pts.map((p) => `${f(p.x)} ${f(p.y)}`).join("L")}` + head(b, b.x - a.x, b.y - a.y, size.head);
    }
  }
  if (spec.translate) {
    const a = rel(add(origin, z, size.from / scale));
    const b = rel(add(origin, z, size.to / scale));
    // Seen end-on the shaft is a dot: no arrow beats a misleading one.
    if (a && b && Math.hypot(b.x - a.x, b.y - a.y) > size.head) out.line = `M${f(a.x)} ${f(a.y)}L${f(b.x)} ${f(b.y)}` + head(b, b.x - a.x, b.y - a.y, size.head);
  }
  return out;
}

/** Signed area of a screen polyline (y down): negative when it runs counter-clockwise as seen. */
export function screenWinding(points: readonly { x: number; y: number }[]): number {
  let s = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i], q = points[(i + 1) % points.length];
    s += p.x * q.y - q.x * p.y;
  }
  return s / 2;
}
