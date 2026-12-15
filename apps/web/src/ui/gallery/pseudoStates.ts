/**
 * Static hover, focus-visible and pressed states for the gallery: put
 * data-force-hover, data-force-focus or data-force-active on the element that
 * would match the pseudo-class (ForceState sets them for a subtree). The
 * twinned rules come from ForceState, so the gallery has one mechanism; this
 * hook only makes sure they exist. Dev gallery only.
 */
import { useLayoutEffect } from "react";
import { ensureForcedStates } from "./ForceState";

export function usePseudoStates(): void {
  useLayoutEffect(() => ensureForcedStates());
}
