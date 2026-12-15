import type { SyntheticEvent } from "react";

/**
 * An overlay playing its closing animation (Radix sets data-state="closed" and keeps it mounted
 * until the animation ends) still holds focus, but it no longer owns the keyboard: a shortcut
 * pressed right after Esc closed a menu, Ctrl+K say, belongs to the page, not to nothing.
 */
const closing = (el: EventTarget | null): boolean => (el as Element | null)?.getAttribute?.("data-state") === "closed";

/** Stops the event at the overlay, unless the overlay is on its way out. */
export const stop = (e: Pick<SyntheticEvent, "currentTarget" | "stopPropagation">): void => {
  if (closing(e.currentTarget)) return;
  e.stopPropagation();
};

/**
 * Spread onto portalled overlay content (menus, popovers, dialogs). React
 * bubbles events from a portal to the components that rendered it, so
 * without this an arrow key in an open menu reaches a parent toolbar's
 * roving-focus handler, a click on a menu item reaches the tree row that
 * owns the menu, and a letter typed in a popover runs a global shortcut
 * (the C4 dispatcher listens on window). Escape is unaffected: Radix handles
 * it on the document in the capture phase.
 *
 * Pointer-down events are left alone on purpose: Radix's outside-click
 * detection needs them to reach the document.
 */
export const containOverlayEvents = {
  onKeyDown: stop,
  onKeyUp: stop,
  onClick: stop,
  onDoubleClick: stop,
  onContextMenu: stop,
};

/** Menus also suppress the browser's own context menu over them; they hold no text to copy. */
export const containMenuEvents = {
  ...containOverlayEvents,
  onContextMenu: (e: SyntheticEvent) => {
    e.preventDefault();
    e.stopPropagation();
  },
};
