/**
 * Which part a new mate moves. The solver moves every part that isn't fixed, so two free parts
 * each go half way and meet somewhere neither was. People expect the first pick to move to the
 * second, which stays put (the part being attached goes to what it attaches to). So the draft is
 * solved with the second pick held still; if the first can't move (it is fixed, or its other
 * mates hold it), the second moves to it instead; if neither alone can, whatever can move does.
 */
import type { SolveResult } from "./model";

export function solveDraftMate(
  /** One solve of the assembly with the draft mate, `pin` held still as if fixed. */
  solve: (pin?: string) => SolveResult,
  o: { mateId: string; moves: string; stays: string; fixed: (instance: string) => boolean },
): SolveResult {
  const met = (r: SolveResult) => {
    const st = r.mates.find((m) => m.id === o.mateId)?.status;
    return !r.error && r.status !== "conflicting" && st !== "unsatisfied" && st !== "invalid";
  };
  if (o.moves !== o.stays) {
    for (const pin of [o.stays, o.moves]) {
      // A fixed part is held already: pinning it changes nothing.
      if (o.fixed(pin)) continue;
      const r = solve(pin);
      if (met(r)) return r;
    }
  }
  return solve();
}
