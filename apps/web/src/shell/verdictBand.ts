/**
 * The verdict band's state (docs/design/DESIGN-SYSTEM.md section 1.4): what
 * the open tab's model amounts to, as cells of plain words with the numbers
 * beneath. The open studio publishes its cells; the header shows them in
 * place of the command field. A strength verdict comes from the Analysis
 * panel's last Stress (FEA) run and outlives the panel, so the band still
 * states it after the panel is closed, and says so when the part has changed
 * since.
 */
import { useSyncExternalStore } from "react";

export type VerdictTone = "ok" | "warn" | "bad" | "none" | "busy";

export interface VerdictCell {
  id: string;
  /** What the cell is about, in one word, for the tooltip and assistive technology: "Build". */
  topic: string;
  /** Plain words, first line: "Builds cleanly". */
  words: string;
  /** The numbers beneath: "6 features · 537 ms". */
  numbers: string;
  tone: VerdictTone;
  /** This cell asks for the next action (drawn in volt). At most one per band. */
  act?: boolean;
  /** Opens the place the numbers come from. */
  open?: () => void;
  /** What a press does: "Open Analysis". */
  hint?: string;
  /** 1 stays at every width; 2 and 3 give way first on a narrow window. */
  rank: 1 | 2 | 3;
}

export interface VerdictBandState {
  /** The studio's mode, for the chip beside the branch: "Model", "Sketch". */
  mode: string | null;
  cells: VerdictCell[];
}

let band: VerdictBandState | null = null;
const bandListeners = new Set<() => void>();
const emit = (set: Set<() => void>) => {
  for (const l of [...set]) l();
};

/** The open studio states its verdict (null when it closes or has nothing to state). */
export function publishVerdictBand(next: VerdictBandState | null) {
  band = next;
  emit(bandListeners);
}

export function useVerdictBand(): VerdictBandState | null {
  return useSyncExternalStore(
    (l) => {
      bandListeners.add(l);
      return () => bandListeners.delete(l);
    },
    () => band,
    () => null,
  );
}

/** The last Stress (FEA) run of one tab, already in the panel's own words and number format. */
export interface StrengthVerdict {
  tone: "ok" | "warn" | "bad";
  /** "Safe by 2.3×": the first clause of the panel's headline. */
  words: string;
  /** "SF 4.67 · target 2 · bends 0.566 mm". */
  numbers: string;
  /** The bodies the run was made on (id, size and volume of each): a different key means the part changed since. */
  modelKey: string;
  /** The panel knows the set-up or the part changed since the run. */
  stale: boolean;
}

const strength = new Map<string, StrengthVerdict>();
const strengthListeners = new Set<() => void>();
const storageKey = (key: string) => `graphicad.verdict.${key}`;

/** `key` is "<document id>:<tab id>". Kept for the browser session, so a reload does not forget the check. */
export function publishStrength(key: string, v: StrengthVerdict | null) {
  if (v) strength.set(key, v);
  else strength.delete(key);
  try {
    if (v) sessionStorage.setItem(storageKey(key), JSON.stringify(v));
    else sessionStorage.removeItem(storageKey(key));
  } catch {
    // Blocked storage: the verdict lasts until the page is closed.
  }
  emit(strengthListeners);
}

function readStrength(key: string): StrengthVerdict | null {
  const have = strength.get(key);
  if (have) return have;
  try {
    const v = JSON.parse(sessionStorage.getItem(storageKey(key)) ?? "null") as StrengthVerdict | null;
    if (v && typeof v.words === "string" && typeof v.numbers === "string") {
      strength.set(key, v);
      return v;
    }
  } catch {
    // Nothing kept, or not ours.
  }
  return null;
}

export function useStrength(key: string): StrengthVerdict | null {
  return useSyncExternalStore(
    (l) => {
      strengthListeners.add(l);
      return () => strengthListeners.delete(l);
    },
    () => readStrength(key),
    () => null,
  );
}

/** One key for the bodies a result holds: the same formula the Analysis panel uses to tell a changed part. */
export function modelKeyOf(bodies: readonly { id: string; positions: { length: number }; mass?: { volume?: number } | null }[]): string {
  return bodies.map((b) => `${b.id}:${b.positions.length}:${b.mass?.volume ?? 0}`).join(",");
}
