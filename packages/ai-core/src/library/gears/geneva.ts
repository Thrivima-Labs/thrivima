/**
 * Parametric external Geneva mechanism geometry (wheel + locking-crescent drive crank).
 *
 * For `slots >= 3`, half-slot angle α = π / slots, centre distance C, and pin
 * diameter d_pin:
 * - Crank pin radius R_pin = C · sin(α) (zero-jerk radial slot entry/exit)
 * - Geneva wheel outer radius R_out = sqrt(C² − R_pin²) = C · cos(α)
 * - Slot root radius R_root = C − R_pin (pin clears slot bottom with radial play)
 * - Locking scallop radius R_scallop = R_lock + clearance, centred at distance C
 *   on the sector bisectors (halfway between slots)
 * - Drive crescent outer radius R_lock, cut on the pin side by a clearance arc
 *   so the Geneva tooth tips pass freely during the 2·(π/2 − α) indexing arc.
 */

export interface GenevaSpec {
  slots: number;
  centerDistance: number;
  pinDiameter: number;
  clearance: number;
  thickness: number;
  bore: number;
  /** Locking drum radius on the drive wheel (defaults to ~0.30 * C, clipped to fit inside R_out). */
  lockRadius?: number;
}

export interface GenevaDimensions {
  slots: number;
  centerDistance: number;
  pinDiameter: number;
  clearance: number;
  thickness: number;
  bore: number;
  alpha: number;
  crankRadius: number;
  wheelOuterRadius: number;
  slotHalfWidth: number;
  slotRootRadius: number;
  lockRadius: number;
  scallopRadius: number;
  crescentCutCenterY: number;
  crescentCutRadius: number;
  driveDiscRadius: number;
}

export function genevaDimensions(s: GenevaSpec): GenevaDimensions {
  const slots = Math.max(3, Math.round(s.slots));
  const C = s.centerDistance;
  const alpha = Math.PI / slots;
  const crankRadius = C * Math.sin(alpha);
  const wheelOuterRadius = Math.sqrt(Math.max(1e-6, C * C - crankRadius * crankRadius));
  const slotHalfWidth = s.pinDiameter / 2 + s.clearance;
  const slotRootRadius = C - crankRadius;
  const maxLock = Math.max(s.bore * 0.75 + 2, 0.32 * C);
  const lockRadius = s.lockRadius ?? Math.min(maxLock, Math.max(s.bore * 0.65 + 2, 0.30 * C));
  const scallopRadius = lockRadius + s.clearance;
  // Clearance cut on crescent: centred beyond crankRadius so the crescent opens over +- (90 - 180/N) deg
  // while leaving a hub wall outside the drive bore.
  const crescentCutCenterY = crankRadius * 1.2;
  const crescentCutRadius = Math.max(lockRadius * 1.5, crankRadius * 1.05);
  const driveDiscRadius = crankRadius + s.pinDiameter * 1.45;
  return {
    slots,
    centerDistance: C,
    pinDiameter: s.pinDiameter,
    clearance: s.clearance,
    thickness: s.thickness,
    bore: s.bore,
    alpha,
    crankRadius,
    wheelOuterRadius,
    slotHalfWidth,
    slotRootRadius,
    lockRadius,
    scallopRadius,
    crescentCutCenterY,
    crescentCutRadius,
    driveDiscRadius,
  };
}

/**
 * Self-contained GraphiScript snippet used by both `geneva-wheel` and `geneva-drive`
 * standard library recipes (must stay ES5/strict-subset friendly for both CSG and OpenSCAD).
 */
export const GENEVA_JS = `function genevaCalc(slots, C, pinD, clr) {
  const N = Math.max(3, Math.round(slots));
  const alpha = Math.PI / N;
  const Rpin = C * Math.sin(alpha);
  const Rout = Math.sqrt(Math.max(1e-6, C * C - Rpin * Rpin));
  const rSlot = pinD / 2 + clr;
  const Rlock = 0.3 * C;
  return { N, alpha, Rpin, Rout, rSlot, Rlock, Rscal: Rlock + clr };
}
function genevaSlotPoly(angle, Rroot, Rmax, rSlot) {
  const ca = Math.cos(angle), sa = Math.sin(angle), nx = -sa, ny = ca;
  const cx = Rroot * ca, cy = Rroot * sa;
  const pts = [];
  for (let i = 0; i <= 10; i++) {
    const t = angle + Math.PI / 2 + (Math.PI * i) / 10;
    pts.push([cx + rSlot * Math.cos(t), cy + rSlot * Math.sin(t)]);
  }
  pts.push([Rmax * ca - rSlot * nx, Rmax * sa - rSlot * ny]);
  pts.push([Rmax * ca + rSlot * nx, Rmax * sa + rSlot * ny]);
  return polygon(pts);
}`;
