/**
 * The sign-in page's planetary gearbox, as numbers: involute outlines and the
 * kinematics that keep the teeth in mesh. Pure maths (no three.js) so the 3D
 * scene and the SVG fallback draw the same part, and the tests can check it.
 *
 * Sun 12, planets 18, ring 48, module 2: (12 + 48) / 3 is a whole number, so
 * three planets spaced 120° apart all mesh, and with the ring held the carrier
 * turns at 1 / (1 + 48/12) = 1/5 of the sun. An engineer watching the page
 * should find nothing wrong with it.
 */

export const MODULE = 2;
export const SUN_TEETH = 12;
export const PLANET_TEETH = 18;
export const RING_TEETH = 48;
export const PLANET_COUNT = 3;
/** Sun-to-planet centre distance. */
export const CENTRE_DISTANCE = ((SUN_TEETH + PLANET_TEETH) * MODULE) / 2;
/** Input (sun) turns per output (carrier) turn, with the ring fixed. */
export const RATIO = 1 + RING_TEETH / SUN_TEETH;
export const RING_OUTER_RADIUS = 58;

const PRESSURE_ANGLE = (20 * Math.PI) / 180;
const inv = (a: number) => Math.tan(a) - a;

export type Point = readonly [number, number];

export interface OutlineOptions {
  /** Radius of the tooth tips (default: pitch radius + one module). */
  tipRadius?: number;
  /** Radius of the tooth roots (default: pitch radius − 1.25 modules). */
  rootRadius?: number;
  /** Points per involute flank. */
  flankSamples?: number;
  /** Angle of the first tooth's centre line. */
  phase?: number;
}

/**
 * Closed outline of a spur gear with `teeth` involute teeth, counter-clockwise.
 * With the tip outside the pitch circle it is an external gear. With the tip
 * radius set beyond the pitch circle and the root inside it, the "teeth" are an
 * internal gear's tooth spaces (they share the external tooth's shape).
 */
export function gearOutline(teeth: number, module = MODULE, o: OutlineOptions = {}): Point[] {
  const pitch = (module * teeth) / 2;
  const base = pitch * Math.cos(PRESSURE_ANGLE);
  const tip = o.tipRadius ?? pitch + module;
  const root = o.rootRadius ?? pitch - 1.25 * module;
  const samples = o.flankSamples ?? 6;
  const phase = o.phase ?? 0;
  // Half the tooth's angular width at the base circle; the involute narrows it above.
  const halfAtBase = Math.PI / (2 * teeth) + inv(PRESSURE_ANGLE);
  const halfAt = (r: number) => halfAtBase - (r > base ? inv(Math.acos(base / r)) : 0);
  const flankStart = Math.max(root, base);
  const polar = (r: number, a: number): Point => [r * Math.cos(a), r * Math.sin(a)];
  const pts: Point[] = [];
  for (let k = 0; k < teeth; k++) {
    const c = phase + (k * 2 * Math.PI) / teeth;
    pts.push(polar(root, c - Math.PI / teeth));
    pts.push(polar(root, c - halfAt(flankStart)));
    for (let i = 0; i <= samples; i++) {
      const r = flankStart + ((tip - flankStart) * i) / samples;
      pts.push(polar(r, c - halfAt(r)));
    }
    for (let i = samples; i >= 0; i--) {
      const r = flankStart + ((tip - flankStart) * i) / samples;
      pts.push(polar(r, c + halfAt(r)));
    }
    pts.push(polar(root, c + halfAt(flankStart)));
  }
  return pts;
}

/** The ring gear's inner boundary: tooth spaces that open outward, a tooth centred on each planet at rest. */
export function ringToothSpaces(): Point[] {
  const pitch = (MODULE * RING_TEETH) / 2;
  return gearOutline(RING_TEETH, MODULE, { tipRadius: pitch + 1.25 * MODULE, rootRadius: pitch - MODULE, phase: Math.PI / RING_TEETH });
}

/** Where planet `i` sits around the sun when the carrier is at rest. */
export const planetAngle = (i: number) => (i * 2 * Math.PI) / PLANET_COUNT;

/** Planet `i`'s own rotation at rest: a tooth space facing the sun's tooth on the line of centres. */
export const planetPhase = (i: number) => planetAngle(i) + Math.PI + Math.PI / PLANET_TEETH;

/** Absolute angles of every part for a carrier (output) angle, ring fixed. */
export function poseAt(carrier: number) {
  return {
    carrier,
    sun: RATIO * carrier,
    /** Each planet's spin relative to the carrier it rides on. */
    planetSpin: -(RING_TEETH / PLANET_TEETH) * carrier,
  };
}

/** SVG path data for a closed outline. */
export function outlinePath(pts: readonly Point[], dx = 0, dy = 0): string {
  return `${pts.map(([x, y], i) => `${i ? "L" : "M"}${(x + dx).toFixed(2)} ${(-y + dy).toFixed(2)}`).join("")}Z`;
}
