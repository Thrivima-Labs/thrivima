/**
 * What the Stress panel asks for next, and the arithmetic of dragging a load
 * arrow: pure, so both are tested without a browser.
 */
import type { FeaTrust, Verdict } from "@graphicad/ai-core/src/verdict";

export interface FlowState {
  material: boolean;
  fixture: boolean;
  load: boolean;
  /** Set-up faces an edit renamed or removed. */
  missing: number;
  running: boolean;
  result: boolean;
  stale: boolean;
  verdict?: Verdict;
  trust?: FeaTrust | null;
}

/** One line: the next thing to do, or null when the result speaks for itself. */
export function nextStep(s: FlowState): string | null {
  if (s.running) return null;
  if (s.missing) return "Next: find the faces the last edit renamed.";
  if (!s.material && !s.fixture && !s.load) return "Start with Suggest a set-up, or choose a material and pick faces yourself.";
  if (!s.material) return "Next: choose the material.";
  if (!s.fixture) return "Next: select the faces that are bolted or resting, then Fix.";
  if (!s.load) return "Next: select the face that carries the load, then Push.";
  if (!s.result) return "Ready to run. Drag an arrow in the view to change its force.";
  if (s.stale) return "Next: run it again to check the change.";
  if (s.verdict === "unproven") return "Next: refine the mesh, then read the verdict.";
  if (s.verdict === "not_safe" || s.verdict === "marginal") return "Next: change the part, or reshape it for these loads, then run it again to compare.";
  return null;
}

/** Two significant figures: a drag is a rough gesture, and 53 N reads better than 52.83 N. */
export function niceForce(n: number): number {
  if (!(n > 0)) return 0;
  const step = 10 ** (Math.floor(Math.log10(n)) - 1);
  return Number((Math.round(n / step) * step).toPrecision(2));
}

type P = { x: number; y: number };

/**
 * The force after dragging an arrow's tail by `move` px: twice as long is
 * twice the force. An arrow seen end-on has no length to pull, so up and
 * down stand in for it.
 */
export function draggedForce(force: number, tip: P, tail: P, move: P): number {
  const ax = tail.x - tip.x, ay = tail.y - tip.y;
  const len = Math.hypot(ax, ay);
  const endOn = len < 12;
  const along = endOn ? -move.y : (move.x * ax + move.y * ay) / len;
  const ratio = 1 + along / (endOn ? 60 : len);
  return niceForce(force * Math.min(20, Math.max(0.05, ratio)));
}
