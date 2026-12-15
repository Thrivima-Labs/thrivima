/**
 * Focus after navigation (usability R1: focus fell to <body> after opening a
 * sample, a tab or a palette command). Each page marks where its content
 * starts with `data-sh-main` (a region or its heading); after a
 * route or tab change the shell moves focus there, unless something on the
 * new page already took it (a name field in edit mode, a dialog).
 */

/** True when focus is nowhere useful: on <body>, or on an element that has left the page. */
export function focusIsLost(): boolean {
  const a = document.activeElement;
  return !a || a === document.body || a === document.documentElement || !a.isConnected;
}

/** Moves focus to the page's main content. With `onlyIfLost`, leaves it alone when it is already somewhere. */
export function focusMainContent({ onlyIfLost = false } = {}): boolean {
  if (onlyIfLost && !focusIsLost()) return false;
  const el = document.querySelector<HTMLElement>("[data-sh-main]");
  if (!el) return false;
  // A region that is not focusable of itself (the document's tab content) is made so only
  // for this visit: with a lasting tabIndex, every click on its canvas would focus the region
  // instead of leaving focus where the canvas's own keys expect it (typed sketch values).
  if (!el.hasAttribute("tabindex")) {
    el.tabIndex = -1;
    const release = () => {
      el.removeEventListener("blur", release);
      el.removeEventListener("pointerdown", release, true);
      el.removeAttribute("tabindex");
      if (document.activeElement === el) el.blur();
    };
    el.addEventListener("blur", release);
    el.addEventListener("pointerdown", release, true);
  }
  el.focus({ preventScroll: true });
  return document.activeElement === el;
}

/** After the next paint, so the page that a navigation shows has rendered. */
export function focusMainContentSoon(opts?: { onlyIfLost?: boolean }): void {
  requestAnimationFrame(() => requestAnimationFrame(() => focusMainContent(opts)));
}
