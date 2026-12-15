/**
 * What the sign-in page's DOM and its 3D stage share without React state: the
 * slots the stage frames its object into, how far the page has scrolled, and
 * the slideshow's clock. The scene reads it every frame, so scrolling never
 * re-renders React. No three.js here: the page loads this before the scene.
 */

export interface StageBus {
  /** Boxes the object is framed into: the hero's free column, the story's pinned slot, the closing section's. */
  slots: { hero: HTMLElement | null; part: HTMLElement | null; cta: HTMLElement | null };
  /** px the page has scrolled. */
  scroll: number;
  /** 0–3 through the story: chapter i runs from i to i + 1. */
  chapters: number;
  /** 0–1: how far the closing section has come into view. */
  cta: number;
  /** Which object the stage shows; the scene decides from what is on screen. */
  view: "hero" | "part";
  /** Told about every scroll change: a scene drawn on demand redraws then. */
  listeners: Set<() => void>;
}

export function createStageBus(): StageBus {
  return { slots: { hero: null, part: null, cta: null }, scroll: 0, chapters: 0, cta: 0, view: "hero", listeners: new Set() };
}

export function notify(bus: StageBus): void {
  for (const f of bus.listeners) f();
}

/** The slideshow's side of the stage: it has no controls; the scene keeps its clock and moves it on. */
export interface ShowBus {
  playing: boolean;
  /** The scene calls this when a slide's time is up. */
  advance: () => void;
}

/**
 * The showcase, in order, and how long each slide stays from the moment it
 * starts to build: long enough for its build and a few seconds of running.
 * The machining slide runs a whole program, so it stays a little longer.
 */
export const SLIDES = [
  { id: "gearbox", seconds: 7 },
  { id: "turbine", seconds: 7 },
  { id: "engine", seconds: 7.5 },
  { id: "cnc", seconds: 8 },
] as const;

/** Scrolls the page so chapter `i` of the story starts in view. */
export function scrollToChapter(root: HTMLElement, track: HTMLElement, i: number, smooth: boolean): void {
  const top = track.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop;
  const run = track.offsetHeight - root.clientHeight;
  root.scrollTo({ top: top + ((i + 0.04) / 3) * run, behavior: smooth ? "smooth" : "auto" });
}
