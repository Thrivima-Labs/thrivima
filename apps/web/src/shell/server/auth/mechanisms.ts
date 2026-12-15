/**
 * The kinematics behind the engine on the sign-in stage, kept free of
 * three.js so they can be tested: the inline four's slider-crank.
 */

// ------------------------------------------------------------------ engine

/** Bore and stroke (mm): a square two-litre four. */
export const BORE = 86;
export const STROKE = 86;
export const CRANK_RADIUS = STROKE / 2;
/** Connecting rod, centre to centre (mm). */
export const ROD_LENGTH = 145;
/** Cylinder centres along the crank (mm). */
export const CYLINDER_PITCH = 96;
export const CYLINDERS = 4;
/** Crank throw angles: 1 and 4 together, 2 and 3 opposite, as on every inline four. */
export const THROWS = [0, Math.PI, Math.PI, 0] as const;
export const FIRING_ORDER = [1, 3, 4, 2] as const;
/** Swept volume (cm³). */
export const DISPLACEMENT = (CYLINDERS * Math.PI * (BORE / 2) ** 2 * STROKE) / 1000;

/** x of cylinder i's centre (mm), the crank centred on x = 0. */
export const cylinderX = (i: number) => (i - (CYLINDERS - 1) / 2) * CYLINDER_PITCH;

/** The crankpin of a throw at angle `a` (crank angle plus throw), in the plane across the crank: [y, z]. */
export function crankPin(a: number): [number, number] {
  return [CRANK_RADIUS * Math.cos(a), CRANK_RADIUS * Math.sin(a)];
}

/** Height of the piston pin above the crank axis for a throw at angle `a` (top dead centre at a = 0). */
export function pistonPin(a: number): number {
  const s = CRANK_RADIUS * Math.sin(a);
  return CRANK_RADIUS * Math.cos(a) + Math.sqrt(ROD_LENGTH ** 2 - s * s);
}

/** The rod's lean about the crank axis: the angle that points its big end's +y at the piston pin. */
export function rodLean(a: number): number {
  const [y, z] = crankPin(a);
  return Math.atan2(-z, pistonPin(a) - y);
}

/** How far piston 1 is below top dead centre (mm) at crank angle `theta`. */
export const belowTopDeadCentre = (theta: number) => CRANK_RADIUS + ROD_LENGTH - pistonPin(theta + THROWS[0]);
