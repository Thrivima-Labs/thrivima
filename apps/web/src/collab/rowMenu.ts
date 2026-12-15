/**
 * Context menus on collaboration rows and cards (addendum UX-B): a
 * right-click, the context-menu key, Shift+F10 or a touch long-press opens
 * the row's menu at the pointer, or at the row for the keyboard. The row
 * takes focus first, so Esc hands focus back to it (S0's menu returns focus
 * to what had it when the menu opened). Items come from S0's model (icon,
 * label, shortcut hint, disabled with a reason, danger) through
 * `openContextMenuAt`, which focuses the first item when the keyboard asked.
 */
import type { KeyboardEvent, MouseEvent, PointerEvent } from "react";
import { isContextMenuKey, isKeyboardContextMenu, type MenuItem, menuPointFor, openContextMenuAt } from "../ui";

const LONG_PRESS_MS = 550;
const LONG_PRESS_TOLERANCE = 8;

interface ActivePress {
  el: HTMLElement;
  timer: ReturnType<typeof setTimeout>;
  x: number;
  y: number;
  pointerId: number;
}

// Stored outside render closures so a re-render between pointerDown and pointerUp/Move/Cancel
// never strands an uncancelled long-press timer.
const presses = new WeakMap<HTMLElement, ActivePress>();
let activePress: ActivePress | null = null;

function clearPress(el?: HTMLElement | null) {
  const p = el ? presses.get(el) : activePress;
  if (!p) return;
  clearTimeout(p.timer);
  presses.delete(p.el);
  if (activePress === p) activePress = null;
}

function swallowNextClick() {
  if (typeof window === "undefined") return;
  const stop = (ev: Event) => {
    ev.preventDefault();
    ev.stopPropagation();
  };
  window.addEventListener("click", stop, { capture: true, once: true });
  setTimeout(() => window.removeEventListener("click", stop, { capture: true }), 800);
}

function open(el: HTMLElement, at: { x: number; y: number }, items: () => MenuItem[]) {
  // Like a CAD selection: the row a menu is for becomes the focused one first, so Esc comes back to it.
  if (document.activeElement !== el && !el.contains(document.activeElement)) el.focus({ preventScroll: true });
  const list = items();
  if (list.length) openContextMenuAt(at.x, at.y, list);
}

/**
 * Props for a row or card that has a context menu. `items` is called each
 * time the menu opens, so labels and disabled states are current. Spread
 * them on a focusable element (a button, or an element with tabIndex).
 * S0's input helpers decide what counts: a right-click, Shift+F10 or the
 * menu key (the menu then opens at the row), or a touch long-press.
 */
export function rowMenu(items: () => MenuItem[]) {
  return {
    "data-menu": "",
    onContextMenu: (e: MouseEvent<HTMLElement>) => {
      // A nested row (a reply inside a thread) handles its own menu.
      if (e.defaultPrevented) return;
      e.preventDefault();
      const target = e.currentTarget;
      open(target, isKeyboardContextMenu(e) ? menuPointFor(target) : { x: e.clientX, y: e.clientY }, items);
    },
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
      if (e.defaultPrevented || !isContextMenuKey(e)) return;
      if (e.target !== e.currentTarget && (e.target as HTMLElement).closest("[data-menu]") !== e.currentTarget) return;
      e.preventDefault();
      open(e.currentTarget, menuPointFor(e.currentTarget), items);
    },
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      clearPress();
      if (e.pointerType !== "touch" && e.pointerType !== "pen") return;
      const el = e.currentTarget;
      const at = { x: e.clientX, y: e.clientY };
      const entry: ActivePress = {
        el,
        x: at.x,
        y: at.y,
        pointerId: e.pointerId,
        timer: setTimeout(() => {
          if (presses.get(el) === entry) presses.delete(el);
          if (activePress === entry) activePress = null;
          if (!el.isConnected) return;
          swallowNextClick();
          open(el, at, items);
        }, LONG_PRESS_MS),
      };
      presses.set(el, entry);
      activePress = entry;
    },
    onPointerMove: (e: PointerEvent<HTMLElement>) => {
      const p = presses.get(e.currentTarget) ?? activePress;
      if (!p || e.pointerId !== p.pointerId) return;
      if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > LONG_PRESS_TOLERANCE) clearPress(p.el);
    },
    onPointerUp: (e: PointerEvent<HTMLElement>) => {
      clearPress(e.currentTarget);
      clearPress();
    },
    onPointerCancel: (e: PointerEvent<HTMLElement>) => {
      clearPress(e.currentTarget);
      clearPress();
    },
    onPointerLeave: (e: PointerEvent<HTMLElement>) => {
      clearPress(e.currentTarget);
    },
  };
}

/** The items that are there: menus list `cond && item` entries. */
export function compact(items: readonly (MenuItem | false | null | undefined)[]): MenuItem[] {
  return items.filter((i): i is MenuItem => !!i);
}

/** A "Suggested" group for the top of a menu (UX-C): at most three items, then a separator. */
export function suggested(items: (MenuItem | false | null | undefined)[]): MenuItem[] {
  const picked = items.filter((i): i is MenuItem => !!i).slice(0, 3);
  return picked.length ? [{ kind: "label", label: "Suggested" }, ...picked, { kind: "separator" }] : [];
}

/**
 * Arrow keys between the rows of a list (one Tab stop for the whole list):
 * ↑/↓ move, Home and End jump. `selector` picks the rows.
 */
export function rovingKeys(selector: string) {
  return (e: KeyboardEvent<HTMLElement>) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    const target = e.target as HTMLElement;
    if (target.closest("input, textarea, [contenteditable=true]")) return;
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>(selector)];
    const i = rows.findIndex((r) => r === target || r.contains(target));
    if (i < 0) return;
    const next = e.key === "Home" ? 0 : e.key === "End" ? rows.length - 1 : e.key === "ArrowDown" ? Math.min(i + 1, rows.length - 1) : Math.max(i - 1, 0);
    e.preventDefault();
    rows[next]?.focus();
  };
}
