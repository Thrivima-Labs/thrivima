/**
 * The keyboard and touch ways into a context menu (UX-B): Shift+F10, the
 * context-menu key and a touch long-press. No React here, so vitest covers it
 * in Node; ContextMenu re-exports everything.
 */
/** Shift+F10 or the context-menu key: the keyboard's right-click (UX-B). */
export function isContextMenuKey(e: Pick<KeyboardEvent, "key" | "shiftKey" | "ctrlKey" | "altKey" | "metaKey">): boolean {
  if (e.ctrlKey || e.altKey || e.metaKey) return false;
  return e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey);
}

/**
 * Whether a contextmenu event came from the keyboard. Chrome reports
 * button -1 and the focused element's centre; other browsers report the
 * page origin.
 */
export function isKeyboardContextMenu(e: Pick<MouseEvent, "button" | "clientX" | "clientY">): boolean {
  return e.button === -1 || (e.clientX === 0 && e.clientY === 0);
}

/** Where a menu opened from the keyboard on `el` belongs: just inside its top-left corner, or its centre when it is small. */
export function menuPointFor(el: Element): { x: number; y: number } {
  const r = el.getBoundingClientRect();
  const x = r.width > 48 ? r.left + 16 : r.left + r.width / 2;
  const y = r.height > 48 ? r.top + 16 : r.top + r.height / 2;
  return { x: Math.round(x), y: Math.round(y) };
}

export interface LongPressOptions {
  /** Milliseconds the finger must stay down. Default 550. */
  delay?: number;
  /** How far it may drift, in CSS px, before the press counts as a drag. Default 8. */
  tolerance?: number;
}

interface PointerLike {
  pointerType: string;
  pointerId: number;
  clientX: number;
  clientY: number;
}

/**
 * Pointer handlers that call `onLongPress` when a touch or pen stays down,
 * for surfaces that open menus with `openContextMenuAt` (the canvas, custom
 * rows). `ContextMenu` triggers have this built in. The tap that ends a long
 * press is swallowed, so it does not also select. Spread them on the element:
 * `<div {...longPress((at) => openContextMenuAt(at.x, at.y, items()))} />`.
 */
export function longPress(onLongPress: (at: { x: number; y: number }) => void, opts: LongPressOptions = {}) {
  const delay = opts.delay ?? 550;
  const tolerance = opts.tolerance ?? 8;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let start: { x: number; y: number; id: number } | null = null;
  const clear = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    start = null;
  };
  return {
    onPointerDown(e: PointerLike) {
      clear();
      if (e.pointerType !== "touch" && e.pointerType !== "pen") return;
      const at = { x: e.clientX, y: e.clientY, id: e.pointerId };
      start = at;
      timer = setTimeout(() => {
        timer = null;
        start = null;
        swallowNextClick();
        onLongPress({ x: at.x, y: at.y });
      }, delay);
    },
    onPointerMove(e: PointerLike) {
      if (!start || e.pointerId !== start.id) return;
      if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > tolerance) clear();
    },
    onPointerUp: clear,
    onPointerCancel: clear,
    onPointerLeave: clear,
  };
}

function swallowNextClick() {
  const stop = (ev: Event) => {
    ev.preventDefault();
    ev.stopPropagation();
  };
  window.addEventListener("click", stop, { capture: true, once: true });
  setTimeout(() => window.removeEventListener("click", stop, { capture: true }), 800);
}
