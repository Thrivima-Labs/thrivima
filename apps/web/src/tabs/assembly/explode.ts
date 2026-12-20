/**
 * Explode steps as the Explode panel lists them (plan 4.9 task 9): in order,
 * described in words, and moved up or down by giving them new order keys.
 */
import type { ExplodeStepEntry, Vec3 } from "./model";

export type Axis = "x" | "y" | "z";
const AXES: Axis[] = ["x", "y", "z"];

/** The steps in the order they play: by order key, then by id for steps saved before they had one. */
export function orderedSteps(steps: readonly ExplodeStepEntry[]): ExplodeStepEntry[] {
  return [...steps].sort((a, b) => cmp(a.order ?? "", b.order ?? "") || cmp(a.id, b.id));
}
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** A step's move as one axis and a signed distance; a move along no single axis keeps its largest part. */
export function axisOf(translate: Vec3): { axis: Axis; distance: number } {
  let k = 2;
  for (let i = 0; i < 3; i++) if (Math.abs(translate[i]) > Math.abs(translate[k]) + 1e-9) k = i;
  return { axis: AXES[k], distance: translate[k] };
}

/** The move along `axis` by `distance`, the other two at 0. */
export function translateOf(axis: Axis, distance: number): Vec3 {
  return AXES.map((a) => (a === axis ? distance : 0)) as Vec3;
}

/** "Part 1 (2) · 50 mm along +Z": what a step moves, how far, and any rotation. */
export function stepSummary(step: ExplodeStepEntry, nameOf: (id: string) => string, units: "mm" | "in" = "mm"): string {
  const names = step.instances.map(nameOf);
  const who = names.length === 0 ? "No parts" : names.length <= 2 ? names.join(", ") : `${names[0]} and ${names.length - 1} more`;
  const f = new Intl.NumberFormat("en", { maximumFractionDigits: units === "in" ? 2 : 1 });
  const nonZero = step.translate.filter((v) => Math.abs(v) > 1e-6).length;
  let move: string;
  if (nonZero > 1) {
    const scale = units === "in" ? 1 / 25.4 : 1;
    const [x, y, z] = step.translate.map((v) => f.format(v * scale));
    move = `(${x}, ${y}, ${z}) ${units}`;
  } else {
    const { axis, distance } = axisOf(step.translate);
    const d = units === "in" ? distance / 25.4 : distance;
    move = `${f.format(Math.abs(d))} ${units} along ${distance < 0 ? "−" : "+"}${axis.toUpperCase()}`;
  }
  const rot = step.rotate_angle && Math.abs(step.rotate_angle) > 1e-6 ? `, rotate ${f.format(step.rotate_angle)}°` : "";
  return `${who} · ${move}${rot}`;
}

/**
 * New order keys that move step `id` one place up (-1) or down (+1). Every
 * step gets a key, so steps saved before they had one keep their place too.
 * Returns null when the step is already at that end.
 */
export function reorder(steps: readonly ExplodeStepEntry[], id: string, dir: -1 | 1, between: (a: string | null, b: string | null) => string): Record<string, string> | null {
  const list = orderedSteps(steps);
  const i = list.findIndex((s) => s.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return null;
  [list[i], list[j]] = [list[j], list[i]];
  const keys: Record<string, string> = {};
  let prev: string | null = null;
  for (const s of list) {
    prev = between(prev, null);
    keys[s.id] = prev;
  }
  return keys;
}

/** The key that puts a new step after every existing one. */
export function nextOrder(steps: readonly ExplodeStepEntry[], between: (a: string | null, b: string | null) => string): string {
  const last = orderedSteps(steps).at(-1);
  return between(last?.order ?? null, null);
}
