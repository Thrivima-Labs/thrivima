/**
 * The one Deform being edited, shared by its dialog section (DeformPanel)
 * and the viewport's cage (cageOverlay): the cages the rebuild reported, the
 * edit state, the falloff as the wheel changes it, what is hovered, and the
 * Δ readout beside the cursor. The panel registers `commit`, which turns a
 * finished gesture into one draft step (so one undo step).
 */
import { useSyncExternalStore } from "react";
import type { CageData, V3 } from "./field";
import type { CageEdit } from "./cageState";

export interface DeformSession {
  featureId: string;
  cages: CageData[];
  edit: CageEdit;
  falloffMm: number;
  cubic: boolean;
  /** A principal plane to mirror across with Ctrl (origin, normal), or null: the cage's own middle. */
  mirrorPlane: { origin: V3; normal: V3 } | null;
  hover: string | null;
  /** Rubber band in CSS px relative to the canvas, while one is drawn. */
  band: { x0: number; y0: number; x1: number; y1: number } | null;
  hud: { x: number; y: number; text: string } | null;
  readOnly: boolean;
  /** Draw the cage but take no input (Show cage after apply). */
  passive: boolean;
  /** Save `moves` (and the falloff, when the wheel changed it) as one step. */
  commit(moves: Record<string, unknown>[], falloffMm?: number): void;
  /** Screen reader line (the panel's live region speaks it). */
  say(text: string): void;
}

type Listener = () => void;
let current: DeformSession | null = null;
const listeners = new Set<Listener>();

export const deformStore = {
  get: () => current,
  set(next: DeformSession | null) {
    current = next;
    for (const l of listeners) l();
  },
  update(patch: Partial<DeformSession>) {
    if (!current) return;
    current = { ...current, ...patch };
    for (const l of listeners) l();
  },
  subscribe(l: Listener) {
    listeners.add(l);
    return () => listeners.delete(l);
  },
};

export function useDeformSession(): DeformSession | null {
  return useSyncExternalStore(deformStore.subscribe, deformStore.get, deformStore.get);
}

/** A principal plane ref as (origin, normal); others mirror across the cage's middle. */
export function principalPlane(ref: string | undefined): { origin: V3; normal: V3 } | null {
  switch (ref) {
    case "plane:right":
      return { origin: [0, 0, 0], normal: [1, 0, 0] };
    case "plane:front":
      return { origin: [0, 0, 0], normal: [0, 1, 0] };
    case "plane:top":
      return { origin: [0, 0, 0], normal: [0, 0, 1] };
    default:
      return null;
  }
}
