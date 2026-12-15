/**
 * The part the sign-in page's story builds: a pillow block, the bearing
 * housing that carries a shaft above a bolted-down base. Millimetres, y up,
 * the base's underside on y = 0, the shaft along z. The 3D model, the drawing
 * and the numbers the story quotes (size, mass, centre of mass) all come from
 * here, so they agree.
 */

export type Point = [number, number];

export const BASE = { length: 140, width: 70, thickness: 14, corner: 8 } as const;
/** Four clearance holes for M10 bolts. */
export const HOLES = { d: 11, pitchX: 110, pitchZ: 44 } as const;
export const SHAFT_HEIGHT = 56;
export const HOUSING_RADIUS = 34;
export const BORE = 40;
/** The housing's length along the shaft. */
export const HOUSING_WIDTH = 44;
/** Gussets from the housing's sides down to the base, in the front plane. */
export const RIB = { reach: 24, height: 30, thickness: 10 } as const;
/** The branch's lightening slot, through the housing under the bore. */
export const POCKET = { width: 36, height: 12, centreY: 24, corner: 5 } as const;
/** The grease nipple added on main, on top of the housing. */
export const NIPPLE = { radius: 3, height: 9 } as const;
export const STEEL = 7.85e-3; // g/mm³

export const OVERALL: [number, number, number] = [BASE.length, SHAFT_HEIGHT + HOUSING_RADIUS, BASE.width];

/** Points along an arc, both ends included. */
export function arc(cx: number, cy: number, r: number, a0: number, a1: number, n = 24): Point[] {
  return Array.from({ length: n + 1 }, (_, i) => {
    const a = a0 + ((a1 - a0) * i) / n;
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  });
}

/** A rounded rectangle, counter-clockwise. */
export function roundedRect(w: number, h: number, r: number, cx = 0, cy = 0): Point[] {
  const x0 = cx - w / 2 + r;
  const x1 = cx + w / 2 - r;
  const y0 = cy - h / 2 + r;
  const y1 = cy + h / 2 - r;
  return [
    ...arc(x1, y0, r, -Math.PI / 2, 0, 12),
    ...arc(x1, y1, r, 0, Math.PI / 2, 12),
    ...arc(x0, y1, r, Math.PI / 2, Math.PI, 12),
    ...arc(x0, y0, r, Math.PI, (3 * Math.PI) / 2, 12),
  ];
}

/** The base in plan (x, z). */
export const baseOutline = () => roundedRect(BASE.length, BASE.width, BASE.corner);
/** Hole centres in plan (x, z). */
export const holeCentres = (): Point[] =>
  [-1, 1].flatMap((sx) => [-1, 1].map((sz): Point => [(sx * HOLES.pitchX) / 2, (sz * HOLES.pitchZ) / 2]));

/** The housing's front outline (x, y), from `bottom` up: straight sides, a round top about the shaft. */
export function housingOutline(bottom = 0): Point[] {
  const R = HOUSING_RADIUS;
  return [[-R, bottom], [R, bottom], ...arc(0, SHAFT_HEIGHT, R, 0, Math.PI, 32)];
}

/** A gusset (x, y) on side `s` (−1 left, +1 right). */
export function ribOutline(s: -1 | 1): Point[] {
  const x = s * HOUSING_RADIUS;
  const pts: Point[] = [[x, BASE.thickness], [x + s * RIB.reach, BASE.thickness], [x, BASE.thickness + RIB.height]];
  return s > 0 ? pts : (pts.reverse() as Point[]);
}

export const boreOutline = () => arc(0, SHAFT_HEIGHT, BORE / 2, 0, Math.PI * 2, 48).slice(0, -1);
export const pocketOutline = () => roundedRect(POCKET.width, POCKET.height, POCKET.corner, 0, POCKET.centreY);

/** Signed area and centroid of a polygon. */
export function shoelace(pts: readonly Point[]): { area: number; cx: number; cy: number } {
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[(i + 1) % pts.length];
    const k = x0 * y1 - x1 * y0;
    a += k;
    cx += (x0 + x1) * k;
    cy += (y0 + y1) * k;
  }
  a /= 2;
  return { area: Math.abs(a), cx: cx / (6 * a), cy: cy / (6 * a) };
}

export type Variant = "v1" | "merged";

export interface MassProperties {
  /** mm³ */
  volume: number;
  /** kg */
  mass: number;
  /** Centre of mass (x, y, z), mm. */
  com: [number, number, number];
}

/**
 * Volume, mass and centre of mass of the solid, from its outlines: the base
 * plate, the housing above it less the bore (and on the merged design the
 * slot), the two gussets, and on the merged design the grease nipple.
 */
export function massProperties(variant: Variant): MassProperties {
  const parts: { v: number; x: number; y: number; z: number }[] = [];
  const add = (v: number, x: number, y: number, z = 0) => parts.push({ v, x, y, z });

  const plate = shoelace(baseOutline()).area - holeCentres().length * Math.PI * (HOLES.d / 2) ** 2;
  add(plate * BASE.thickness, 0, BASE.thickness / 2);

  const housing = shoelace(housingOutline(BASE.thickness));
  add(housing.area * HOUSING_WIDTH, housing.cx, housing.cy);
  add(-Math.PI * (BORE / 2) ** 2 * HOUSING_WIDTH, 0, SHAFT_HEIGHT);
  if (variant === "merged") add(-shoelace(pocketOutline()).area * HOUSING_WIDTH, 0, POCKET.centreY);

  for (const s of [-1, 1] as const) {
    const rib = shoelace(ribOutline(s));
    add(rib.area * RIB.thickness, rib.cx, rib.cy);
  }
  if (variant === "merged") add(Math.PI * NIPPLE.radius ** 2 * NIPPLE.height, 0, SHAFT_HEIGHT + HOUSING_RADIUS + NIPPLE.height / 2);

  const volume = parts.reduce((s, p) => s + p.v, 0);
  const at = (k: "x" | "y" | "z") => parts.reduce((s, p) => s + p.v * p[k], 0) / volume;
  return { volume, mass: (volume * STEEL) / 1000, com: [at("x"), at("y"), at("z")] };
}
