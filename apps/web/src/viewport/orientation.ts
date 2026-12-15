/**
 * The direction of view as a value (docs/design/DESIGN-SYSTEM.md section 3):
 * elevation and azimuth in whole degrees, the facet of the orientation block
 * the camera looks most squarely at, and that facet in words. The block's
 * readout, its accessible name and the status strip all read from here, so
 * they cannot disagree.
 */
import { nearestOrientation, type AxisTriple } from "./orientationGyro";

/** Within this of a facet's own direction the view takes the facet's name; further off it is "Free". */
const ON_VIEW = (1.5 * Math.PI) / 180;

export interface Orientation {
  /** Degrees above the horizon: 90 looks straight down on the top, -90 up at the bottom. */
  elevation: number;
  /** Degrees round the vertical from the front, positive towards the right: front 0, right 90, back 180, left -90. */
  azimuth: number;
  axes: AxisTriple;
  /** The camera is on a standard view, not merely near one. */
  exact: boolean;
  /** "Iso", "Top", "Front right", or "Free" between standard views. */
  name: string;
  /** The faces in sight, top or bottom first: "top-front-right". */
  words: string;
  /** "Iso 35° / 45°": the name, then elevation / azimuth. */
  readout: string;
}

const WORDS: readonly [string, string][] = [["left", "right"], ["front", "back"], ["bottom", "top"]];

/** The faces `axes` looks at, vertical first: [1, -1, 1] is ["top", "front", "right"]. */
export function facetWords(axes: AxisTriple): string[] {
  return [2, 1, 0].filter((i) => axes[i] !== 0).map((i) => WORDS[i][axes[i] > 0 ? 1 : 0]);
}

const deg = (rad: number) => (rad * 180) / Math.PI;
// Math.round(-0.4) is -0: keep the readout from saying "-0°".
const whole = (v: number) => Math.round(v) + 0;

export function orientationOf(theta: number, phi: number): Orientation {
  const elevation = whole(90 - deg(phi));
  // Straight down or up the turn is the roll of the page, still measured from the front.
  let az = (deg(theta) + 90) % 360;
  if (az > 180) az -= 360;
  if (az <= -180) az += 360;
  const azimuth = whole(az);
  const { axes, off } = nearestOrientation(theta, phi);
  const exact = off < ON_VIEW;
  const w = facetWords(axes);
  const iso = axes[0] === 1 && axes[1] === -1 && axes[2] === 1;
  const spoken = w.join(" ");
  const name = !exact ? "Free" : iso ? "Iso" : spoken[0].toUpperCase() + spoken.slice(1);
  return { elevation, azimuth, axes, exact, name, words: w.join("-"), readout: `${name} ${elevation}° / ${azimuth}°` };
}

/**
 * Parse a typed elevation / azimuth string (e.g. "35 / 45", "30, -90", "90 0").
 * Returns radians `{ theta, phi }` matching `orientationOf`, or null if invalid.
 */
export function parseOrientationInput(text: string): { theta: number; phi: number } | null {
  const parts = text
    .replace(/°/g, "")
    .trim()
    .split(/[\s/,;]+/)
    .filter(Boolean);
  if (parts.length !== 2) return null;
  const elev = Number(parts[0]);
  const azim = Number(parts[1]);
  if (!Number.isFinite(elev) || !Number.isFinite(azim)) return null;
  const clampedElev = Math.max(-89.9, Math.min(89.9, elev));
  const phi = ((90 - clampedElev) * Math.PI) / 180;
  const theta = ((azim - 90) * Math.PI) / 180;
  return { theta, phi };
}
