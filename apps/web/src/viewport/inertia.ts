/**
 * Orbit inertia (plan §3.9, "Other preferences"): off by default. When on,
 * an orbit drag released while moving keeps turning and slows to a stop,
 * as a trackball would. Reduced motion always turns it off.
 *
 * The preference is the user's, kept with the other app preferences under
 * `graphicad.pref.orbitInertia`; the Views menu, the palette and
 * Preferences all change the same value, and every view follows it live.
 */
import { useSyncExternalStore } from "react";
import { prefKey, PREFS_EVENT } from "../shell/prefs";

// Read when used, not at load: prefs.ts imports the navigation, which imports this module.
const key = () => prefKey("orbitInertia");

/** Speed kept per 60 Hz frame (plan §3.9: 0.88). */
export const INERTIA_DAMPING = 0.88;
/** The spin stops below this many radians per 60 Hz frame (plan §3.9). */
export const INERTIA_STOP = 0.0005;
/** A release this long after the last move is a stop, not a flick: nothing spins. */
export const INERTIA_RELEASE_MS = 60;

export function readOrbitInertia(): boolean {
  try {
    return localStorage.getItem(key()) === "true";
  } catch {
    return false;
  }
}

export function setOrbitInertia(on: boolean): void {
  try {
    localStorage.setItem(key(), JSON.stringify(on));
  } catch {
    // Blocked storage: the choice lasts for this visit only.
    memory = on;
  }
  window.dispatchEvent(new CustomEvent(PREFS_EVENT, { detail: { orbitInertia: on } }));
}

let memory: boolean | null = null;
const current = () => memory ?? readOrbitInertia();

function subscribe(l: () => void) {
  window.addEventListener(PREFS_EVENT, l);
  window.addEventListener("storage", l);
  return () => {
    window.removeEventListener(PREFS_EVENT, l);
    window.removeEventListener("storage", l);
  };
}

/** The preference, for menus and Preferences. */
export function useOrbitInertia(): [boolean, (on: boolean) => void] {
  return [useSyncExternalStore(subscribe, current, current), setOrbitInertia];
}

/** Follows the preference outside React (a view's navigation); returns the unsubscribe function. */
export function onOrbitInertia(cb: (on: boolean) => void): () => void {
  const l = () => cb(current());
  return subscribe(l);
}

export const orbitInertia = current;

/**
 * The angular speed to keep spinning at, radians per ms, from the last
 * moves of a drag (time and turn of each), or null when the release was a
 * stop: no recent move, or too slow to be worth a spin.
 */
export function releaseSpeed(moves: readonly { t: number; dTheta: number; dPhi: number }[], releasedAt: number): { theta: number; phi: number } | null {
  const last = moves[moves.length - 1];
  if (!last || releasedAt - last.t > INERTIA_RELEASE_MS) return null;
  // The moves in the last 80 ms make the speed: one jittery event does not.
  const recent = moves.filter((m) => last.t - m.t <= 80);
  const first = recent[0];
  const span = Math.max(last.t - first.t, 8);
  let theta = 0, phi = 0;
  for (const m of recent.slice(1)) {
    theta += m.dTheta;
    phi += m.dPhi;
  }
  if (recent.length < 2) {
    theta = last.dTheta;
    phi = last.dPhi;
  }
  const v = { theta: theta / span, phi: phi / span };
  return Math.hypot(v.theta, v.phi) * (1000 / 60) < INERTIA_STOP * 4 ? null : v;
}
