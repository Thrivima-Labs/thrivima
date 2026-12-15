/**
 * Type labels next to feature glyphs (docs/design/feature-icon-language.md):
 * on by default in the feature tree, off by default in the toolbar, which
 * already labels its main tools where there is room. Kept with the other app
 * preferences under `graphicad.pref.treeLabels` and `.toolbarLabels`; the
 * tree's menu and Preferences change the same values and every list follows
 * them live (PREFS_EVENT), as orbit inertia does (viewport/inertia.ts).
 */
import { useSyncExternalStore } from "react";
import { prefKey, PREFS_EVENT } from "./prefs";

export type LabelPlace = "tree" | "toolbar";

const DEFAULTS: Record<LabelPlace, boolean> = { tree: true, toolbar: false };
const name = (p: LabelPlace) => (p === "tree" ? "treeLabels" : "toolbarLabels");
// Blocked storage: the choice lasts for this visit only.
const memory: Partial<Record<LabelPlace, boolean>> = {};

export function readLabelPref(p: LabelPlace): boolean {
  if (memory[p] !== undefined) return memory[p]!;
  try {
    const raw = localStorage.getItem(prefKey(name(p)));
    return raw === "true" ? true : raw === "false" ? false : DEFAULTS[p];
  } catch {
    return DEFAULTS[p];
  }
}

export function setLabelPref(p: LabelPlace, on: boolean): void {
  try {
    localStorage.setItem(prefKey(name(p)), JSON.stringify(on));
    delete memory[p];
  } catch {
    memory[p] = on;
  }
  window.dispatchEvent(new CustomEvent(PREFS_EVENT, { detail: { [name(p)]: on } }));
}

function subscribe(l: () => void) {
  window.addEventListener(PREFS_EVENT, l);
  window.addEventListener("storage", l);
  return () => {
    window.removeEventListener(PREFS_EVENT, l);
    window.removeEventListener("storage", l);
  };
}

export function useLabelPref(p: LabelPlace): [boolean, (on: boolean) => void] {
  const read = () => readLabelPref(p);
  return [useSyncExternalStore(subscribe, read, read), (on) => setLabelPref(p, on)];
}
