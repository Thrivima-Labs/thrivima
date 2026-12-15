/**
 * Density (docs/design/DESIGN-SYSTEM.md section 2.4): comfortable, or compact
 * for a laptop or a long feature list. It is a person's choice (Preferences,
 * Layout), never the window's: switching by width would move every bar under
 * their hands. The tokens are in tokens.css under :root[data-density].
 * index.html applies the saved choice before the first paint; this module is
 * only loaded with Preferences, which changes it.
 */
import { useSyncExternalStore } from "react";

export type Density = "comfortable" | "compact";

const KEY = "graphicad.pref.density";
const listeners = new Set<() => void>();

function read(): Density {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "null") === "compact" ? "compact" : "comfortable";
  } catch {
    return "comfortable";
  }
}

let current: Density = typeof localStorage === "undefined" ? "comfortable" : read();

function apply() {
  if (typeof document === "undefined") return;
  if (current === "compact") document.documentElement.dataset.density = "compact";
  else delete document.documentElement.dataset.density;
}
apply();

export function setDensity(d: Density) {
  current = d;
  try {
    localStorage.setItem(KEY, JSON.stringify(d));
  } catch {
    // Private windows: the choice lasts for this visit.
  }
  apply();
  for (const l of [...listeners]) l();
}

export function useDensity(): Density {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
    () => "comfortable",
  );
}
