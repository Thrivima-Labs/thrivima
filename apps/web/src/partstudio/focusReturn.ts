/**
 * Focus goes back to the canvas when a sketch is finished or a feature
 * dialog is done (arm report F9; R5 leftover). The Finish or Done button that
 * had focus is gone with its toolbar or dialog, so the browser drops focus
 * on <body>: Enter, Esc and the view keys then reach nothing in particular,
 * and Tab starts over at the top of the page. While modelling, the keyboard
 * belongs on the graphics area.
 */
import { useEffect, useRef } from "react";

/**
 * Whether focus is lost (on <body>, nowhere, or on an element no longer in
 * the page), so taking it back interrupts nothing: a dialog or field that
 * took focus on purpose keeps it.
 */
export function focusIsLost(active: { isConnected?: boolean } | null, body: unknown): boolean {
  return !active || active === body || active.isConnected === false;
}

/** An element that keeps focus even over a forced return: a dialog or a text field took it. */
export function focusIsTaken(active: { closest?: (sel: string) => unknown } | null): boolean {
  return !!active?.closest?.("[role=dialog], [role=alertdialog], input, textarea, select, [contenteditable=true]");
}

/**
 * Focuses `target()` (without scrolling) once `open` turns false, after the
 * closing UI has unmounted and any panel has put its own focus back. Focus
 * that is lost always comes back; with `force.current` true at that moment (a
 * dialog's Done: the next thing to do is on the model), focus the opener got
 * back comes to the canvas too, unless a dialog or field has taken it.
 */
export function useFocusReturn(open: boolean, target: () => HTMLElement | null | undefined, force?: { current: boolean }): void {
  const was = useRef(open);
  const targetRef = useRef(target);
  targetRef.current = target;
  useEffect(() => {
    const closed = was.current && !open;
    was.current = open;
    if (!closed) return;
    const forced = !!force?.current;
    if (force) force.current = false;
    const id = requestAnimationFrame(() => {
      const a = document.activeElement;
      if (!focusIsLost(a, document.body) && !(forced && !focusIsTaken(a))) return;
      targetRef.current()?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
}
