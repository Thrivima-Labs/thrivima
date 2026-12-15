/**
 * Lessons on the real controls (plan M3 tasks 8 and 9, SH-2): what a step
 * points at, how a step tells it is done, and how a run of a lesson moves on.
 *
 * A step is done when the document shows it (a sketch exists) or when the
 * app's commands do (the Customizer has a changed value: its Reset command is
 * enabled). Reading the command registry, never another area's state, keeps
 * lessons working across tabs owned by other streams.
 *
 * A run only moves forward: once a step is ticked it stays ticked, so
 * switching from the Customizer back to the code does not undo the lesson.
 */
import type { Document } from "../doc/types";
import { englishOf } from "../i18n";

/**
 * A control on screen: the first visible element matching `selector` whose
 * accessible name (aria-label, else its text) matches `name`. Names are the
 * ones the e2e contract keeps (plan 4.3), so they are stable.
 */
export interface CoachTarget {
  selector: string;
  name?: string | RegExp;
  /** Where the callout sits; it flips when there is no room. Default "bottom". */
  side?: "top" | "bottom" | "left" | "right";
}

/** What a step may ask about the app besides the document. */
export interface LessonUi {
  /** Whether command `id` is registered and can run now. */
  commandEnabled(id: string): boolean;
  /** Whether `target` is on screen now. */
  visible(target: CoachTarget): boolean;
}

/** A UI that knows nothing: steps that need it read as not done (tests, servers). */
export const NO_UI: LessonUi = { commandEnabled: () => false, visible: () => false };

export interface StepLike {
  done: (doc: Document, ui: LessonUi) => boolean;
}

/**
 * How far a run has got: from `reached` (steps already ticked), each next
 * step that is done now ticks too, in order. A step that throws counts as not
 * done, so one broken check cannot break the lesson.
 */
export function advance(steps: readonly StepLike[], reached: number, doc: Document, ui: LessonUi): number {
  let n = Math.max(0, Math.min(reached, steps.length));
  while (n < steps.length) {
    let ok = false;
    try {
      ok = steps[n].done(doc, ui);
    } catch {
      ok = false;
    }
    if (!ok) break;
    n++;
  }
  return n;
}

/** Whether an element's accessible name matches: exact for a string (trimmed), any match for a RegExp. */
export function nameMatches(label: string, name: string | RegExp | undefined): boolean {
  if (name == null) return true;
  const s = label.replace(/\s+/g, " ").trim();
  const test = (x: string) => (typeof name === "string" ? x === name : name.test(x));
  // Names are English; in another language the control shows a translation, so its English counts too.
  return test(s) || englishOf(s).some(test);
}

/** The element a target means now, or null. Hidden elements (no box, `hidden`, closed menus) never count. */
export function findTarget(t: CoachTarget, root: ParentNode = document): HTMLElement | null {
  let list: NodeListOf<HTMLElement>;
  try {
    list = root.querySelectorAll<HTMLElement>(t.selector);
  } catch {
    return null;
  }
  for (const el of list) {
    const label = el.getAttribute("aria-label") ?? el.textContent ?? "";
    if (!nameMatches(label, t.name)) continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    if (el.closest("[hidden],[inert],[aria-hidden='true']")) continue;
    return el;
  }
  return null;
}

/**
 * The first of `targets` that is on screen, with the target it matched. A
 * step can name the same action in more than one place (the feature list's
 * Top, or the empty state's "Sketch on Top" when the list is collapsed).
 */
export function findFirstTarget(targets: CoachTarget | readonly CoachTarget[] | undefined, root: ParentNode = document): { el: HTMLElement; target: CoachTarget } | null {
  if (!targets) return null;
  for (const t of Array.isArray(targets) ? targets : [targets as CoachTarget]) {
    const el = findTarget(t, root);
    if (el) return { el, target: t };
  }
  return null;
}

/** Rect math for the callout, kept pure for tests. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Where a callout of `size` goes beside `target` inside `view`: on the
 * preferred side when it fits, else the opposite side, else whichever side
 * has the most room; then slid along that side to stay `margin` inside the view.
 */
export function placeCallout(target: Box, size: { w: number; h: number }, view: { w: number; h: number }, side: CoachTarget["side"] = "bottom", gap = 12, margin = 8): { x: number; y: number; side: NonNullable<CoachTarget["side"]> } {
  const room = {
    top: target.y - gap - margin,
    bottom: view.h - (target.y + target.h) - gap - margin,
    left: target.x - gap - margin,
    right: view.w - (target.x + target.w) - gap - margin,
  };
  const need = (s: keyof typeof room) => (s === "top" || s === "bottom" ? size.h : size.w);
  const opposite = { top: "bottom", bottom: "top", left: "right", right: "left" } as const;
  let s: keyof typeof room = side;
  if (room[s] < need(s)) {
    s = room[opposite[s]] >= need(opposite[s]) ? opposite[s] : (Object.keys(room) as (keyof typeof room)[]).reduce((a, b) => (room[b] - need(b) > room[a] - need(a) ? b : a));
  }
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, Math.max(lo, hi)));
  if (s === "top" || s === "bottom") {
    const x = clamp(target.x + target.w / 2 - size.w / 2, margin, view.w - size.w - margin);
    const y = s === "bottom" ? target.y + target.h + gap : target.y - gap - size.h;
    return { x, y: clamp(y, margin, view.h - size.h - margin), side: s };
  }
  const y = clamp(target.y + target.h / 2 - size.h / 2, margin, view.h - size.h - margin);
  const x = s === "right" ? target.x + target.w + gap : target.x - gap - size.w;
  return { x: clamp(x, margin, view.w - size.w - margin), y, side: s };
}
