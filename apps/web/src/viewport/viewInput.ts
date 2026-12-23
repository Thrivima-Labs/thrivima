/**
 * The view's own input helpers (plan §2.6, §3.9): the keyboard on a focused
 * canvas, the orbit pivot dot, and the one-time trackpad suggestion. The
 * gestures themselves live in CadNavigation; these are the parts that touch
 * the DOM and the rest of the app.
 */
import type * as THREE from "three";
import { phrase } from "../i18n";
import { runCommand } from "../ui/commands";
import { toast } from "../ui";
import { readPersisted, writePersisted } from "../ui/lib/persist";
import { keyStep, type CadNavigation } from "./navigation";

/** What a screen reader announces for the canvas, and what the keys do. */
export const CANVAS_LABEL = "3D view. Arrow keys orbit, Shift for 90 degrees, Ctrl to pan, plus and minus zoom, F fits.";
/** On a phone's simple view, where there are fingers and no keys. */
const SIMPLE_LABEL = "Your design in 3D. Drag to turn it.";
export const nameView = (canvas: HTMLElement, simple: boolean): void => canvas.setAttribute("aria-label", phrase(simple ? SIMPLE_LABEL : CANVAS_LABEL));

/**
 * Makes the canvas a focusable control that orbits, pans and zooms from the
 * keyboard. Only keys aimed at the canvas itself count, and only those it
 * uses are taken, so the command dispatcher still sees F, N, Shift+1… and
 * the sketch tools. Returns the cleanup.
 */
/** Controls that use the arrow keys themselves: text and number fields, roving groups, lists and menus. */
const OWNS_ARROWS = [
  "input", "textarea", "select", "[contenteditable]", ".cm-editor",
  "[role=slider]", "[role=spinbutton]", "[role=radiogroup]", "[role=radio]", "[role=tablist]", "[role=tab]", "[role=toolbar]",
  "[role=listbox]", "[role=option]", "[role=combobox]", "[role=menu]", "[role=menuitem]", "[role=tree]", "[role=treeitem]", "[role=grid]",
].join(", ");

/** The bit of an element the check below needs, so it runs in Node tests. */
export interface KeyTargetLike {
  closest(selector: string): KeyTargetLike | null;
  contains(other: KeyTargetLike): boolean;
}

/**
 * Does a key aimed at `target` steer the view on `canvas`? The canvas's own
 * keys always do. So do keys from a plain control (a selection field, a
 * button) inside the canvas's `[data-view-keys]` box, such as an open feature
 * dialog, where focus sits while a tool waits for picks: "Arrow keys orbit"
 * held only once the canvas itself was focused (QA THR-013).
 */
export function steersView(target: KeyTargetLike | null, canvas: KeyTargetLike): boolean {
  if (!target) return false;
  if (target === canvas) return true;
  const box = canvas.closest("[data-view-keys]");
  return !!box && box.contains(target) && !target.closest(OWNS_ARROWS);
}

export function installViewKeyboard(canvas: HTMLElement, nav: () => CadNavigation, onStep: () => void): () => void {
  canvas.tabIndex = 0;
  canvas.setAttribute("role", "application");
  canvas.setAttribute("aria-roledescription", "3D view");
  canvas.setAttribute("aria-label", phrase(CANVAS_LABEL));
  canvas.setAttribute("aria-keyshortcuts", "ArrowLeft ArrowRight ArrowUp ArrowDown Shift+ArrowLeft Control+ArrowLeft + -");
  // A click focuses the canvas too; the ring shows for Tab and for the view keys only (see viewport.css).
  const onPointer = () => canvas.setAttribute("data-pointer-focus", "");
  const onBlur = () => canvas.removeAttribute("data-pointer-focus");
  const onKey = (e: KeyboardEvent) => {
    if (e.target !== canvas || e.defaultPrevented || e.isComposing) return;
    const step = keyStep(e);
    if (!step) return;
    // Steering the view from the keyboard: now the ring shows. Tool shortcuts after a click do not bring it up.
    onBlur();
    e.preventDefault();
    e.stopPropagation();
    nav().keyStep(step);
    onStep();
  };
  // Keys from controls over the view (an open feature dialog): after their own handlers, which prevent what they use.
  const doc = canvas.ownerDocument;
  const onBoxKey = (e: KeyboardEvent) => {
    if (e.target === canvas || e.defaultPrevented || e.isComposing || !canvas.isConnected) return;
    if (!steersView(e.target instanceof Element ? (e.target as unknown as KeyTargetLike) : null, canvas as unknown as KeyTargetLike)) return;
    const step = keyStep(e);
    if (!step) return;
    e.preventDefault();
    e.stopPropagation();
    nav().keyStep(step);
    onStep();
  };
  canvas.addEventListener("keydown", onKey);
  doc.addEventListener("keydown", onBoxKey);
  canvas.addEventListener("pointerdown", onPointer);
  canvas.addEventListener("blur", onBlur);
  return () => {
    canvas.removeEventListener("keydown", onKey);
    doc.removeEventListener("keydown", onBoxKey);
    canvas.removeEventListener("pointerdown", onPointer);
    canvas.removeEventListener("blur", onBlur);
    onBlur();
    for (const a of ["role", "aria-roledescription", "aria-label", "aria-keyshortcuts"]) canvas.removeAttribute(a);
    canvas.removeAttribute("tabindex");
  };
}

/**
 * The accent dot on the point an orbit turns about (plan §3.9). A DOM
 * element over the canvas: it costs no draw call and stays crisp at any
 * pixel ratio.
 */
export class PivotDot {
  readonly el = document.createElement("div");
  private shown = false;
  private x = NaN;
  private y = NaN;

  constructor(host: HTMLElement) {
    this.el.className = "vp-pivot";
    this.el.setAttribute("aria-hidden", "true");
    this.el.hidden = true;
    host.appendChild(this.el);
  }

  /** Shows the dot over `at` (CSS px in the host), or hides it with null. */
  place(at: { x: number; y: number; visible: boolean } | null) {
    const show = !!at && at.visible;
    if (show !== this.shown) {
      this.shown = show;
      this.el.hidden = !show;
    }
    if (!show || (at!.x === this.x && at!.y === this.y)) return;
    this.x = at!.x;
    this.y = at!.y;
    this.el.style.transform = `translate(${this.x}px, ${this.y}px)`;
  }

  dispose() {
    this.el.remove();
  }
}

const SUGGESTED_KEY = "viewport.trackpadSuggested";

/**
 * Wheel events look like a trackpad's under a mouse preset: offer the
 * Trackpad preset, once per browser (plan §2.6). The action goes through
 * the preference command, so the choice is saved and shown like any other.
 */
export function suggestTrackpad(): void {
  if (readPersisted<boolean>(SUGGESTED_KEY, false)) return;
  writePersisted(SUGGESTED_KEY, true);
  toast({
    title: "Looks like a trackpad: switch navigation?",
    description: "With the Trackpad preset, two-finger scroll pans, pinch zooms and Shift+scroll orbits. You can change it later in Preferences.",
    action: { label: "Use trackpad", run: () => void runCommand("nav.preset.trackpad") },
  });
}

/** Screen position of a world point for the pivot dot, through the view's projector. */
export type Projector = (p: [number, number, number]) => { x: number; y: number; visible: boolean };

export const pivotScreen = (project: Projector, p: THREE.Vector3 | null) => (p ? project([p.x, p.y, p.z]) : null);
