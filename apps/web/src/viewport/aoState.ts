/**
 * Whether the view adds ambient occlusion, and why not when it does not
 * (plan §3.7 B, §3.12). The preference is the user's (Preferences, the
 * palette, the Views menu); the view can still hold it back on a software
 * renderer, for a very large model, or in a display mode without shading,
 * and the Views menu says which.
 */
import { useSyncExternalStore } from "react";
import { PREFS_EVENT, readAmbientOcclusionPref } from "../shell/prefs";
import type { DisplayMode } from "./types";

export type AoBlock = "software" | "phone" | "triangles" | "display" | "section" | null;

/** Plain-language reasons for the Views menu's disabled state. */
export const AO_BLOCK_REASON: Record<Exclude<AoBlock, null>, string> = {
  software: "Off on this computer: the browser is drawing without a graphics card, and ambient occlusion would slow the view down.",
  phone: "Off on phones, to keep the view smooth and the battery cool.",
  triangles: "Off for models over 3 million triangles, to keep the view responsive.",
  display: "Ambient occlusion shows in the Shaded and Shaded with edges display modes.",
  section: "Off while a section view is on: the occlusion is worked out from the whole parts, so it would shade what the section cut away.",
};

let override: boolean | null = null;
/** Dev harnesses and e2e: force AO on or off whatever the GPU (null: decide as usual). */
export function setAmbientOcclusionOverride(on: boolean | null): void {
  override = on;
  emit();
}
export const ambientOcclusionOverride = () => override;

/** Why the active view holds AO back, or null when it may draw it. */
let block: AoBlock = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** The active view reports what holds AO back. */
export function setAoBlock(b: AoBlock): void {
  if (b === block) return;
  block = b;
  emit();
}

/** What holds AO back for a view, by its GPU tier, triangle count and display mode. */
export function aoBlockFor(o: { lowTier: boolean; triangles: number; mode: DisplayMode; phone?: boolean; section?: boolean }, maxTriangles: number): AoBlock {
  // Even when a harness forces AO on: its depth pass draws the bodies whole, which a section is not.
  if (o.section) return "section";
  if (override === true) return null;
  if (o.mode !== "shaded" && o.mode !== "shaded-edges") return "display";
  if (o.lowTier) return "software";
  if (o.phone) return "phone";
  if (o.triangles > maxTriangles) return "triangles";
  return null;
}

/** The user's preference, followed live without a re-render of the view. */
export function aoPreferred(): boolean {
  return override ?? readAmbientOcclusionPref();
}

function subscribe(l: () => void) {
  listeners.add(l);
  window.addEventListener(PREFS_EVENT, l);
  return () => {
    listeners.delete(l);
    window.removeEventListener(PREFS_EVENT, l);
  };
}

/** For the Views menu: the preference and what holds it back. */
export function useAmbientOcclusion(): { on: boolean; block: AoBlock } {
  const on = useSyncExternalStore(subscribe, aoPreferred, aoPreferred);
  const b = useSyncExternalStore(subscribe, () => block, () => block);
  return { on, block: b };
}

/** Listens for preference changes and dev overrides; returns the unsubscribe function. */
export function onAoChange(cb: () => void): () => void {
  return subscribe(cb);
}
