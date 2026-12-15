/**
 * Where focus goes when a dialog closes. Radix returns it to a Dialog.Trigger,
 * but our dialogs are controlled and often opened from a menu item, which is
 * gone by the time the dialog closes. Menus record the element that should
 * get focus back (their trigger, or what was focused before a context menu)
 * and dialogs opened from inside a menu use that instead.
 */
let menuReturn: HTMLElement | null = null;

export function setMenuReturnTarget(el: Element | null): void {
  menuReturn = el instanceof HTMLElement ? el : null;
}

/** The element to refocus after an overlay opened while `active` had focus. */
export function returnTargetFor(active: Element | null): HTMLElement | null {
  if (!(active instanceof HTMLElement) || active === document.body) return null;
  if (active.closest('[role="menu"]')) return menuReturn;
  return active;
}

/**
 * When a menu, popover, dialog or context menu last closed. Closing hands
 * focus back to its trigger, and a tooltip opening on that focus would cover
 * the controls beside it (S6); a tooltip skips a focus that arrives this soon
 * after a close.
 */
let closedAt = -Infinity;
const now = () => (typeof performance === "undefined" ? Date.now() : performance.now());

export function noteOverlayClosed(): void {
  closedAt = now();
}

export function overlayJustClosed(withinMs = 600): boolean {
  return now() - closedAt < withinMs;
}

/** Whether `el` opens a menu, listbox or dialog that is open right now (aria-haspopup with aria-expanded). */
export function popupOpenFrom(el: Element | null): boolean {
  if (!el) return false;
  const popup = el.getAttribute("aria-haspopup");
  return !!popup && popup !== "false" && el.getAttribute("aria-expanded") === "true";
}
