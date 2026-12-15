/**
 * Context menus of the data tabs (UX-B): a Suggested group first (UX-C, at
 * most three items), then the object's own actions, then the generic ones
 * (Rename, Copy name, Hide or Show, How this tool works, Delete).
 */
import type { MenuItem } from "../ui";

/** One menu from its three groups; empty groups and their separators drop out. */
export function sectionedMenu(suggested: MenuItem[], own: MenuItem[], generic: MenuItem[]): MenuItem[] {
  const out: MenuItem[] = [];
  const top = suggested.slice(0, 3);
  if (top.length) out.push({ kind: "label", label: "Suggested" }, ...top);
  if (own.length) out.push({ kind: "separator" }, ...own);
  if (generic.length) out.push({ kind: "separator" }, ...generic);
  return out;
}

/** Copies `text` to the clipboard; quietly does nothing where the clipboard is not available. */
export function copyText(text: string): void {
  void navigator.clipboard?.writeText(text).catch(() => undefined);
}

/** Opens a menu for the focused element with Shift+F10 or the ContextMenu key, at the element's lower left. */
export function isMenuKey(e: { key: string; shiftKey: boolean }): boolean {
  return e.key === "ContextMenu" || (e.shiftKey && e.key === "F10");
}

export function menuPointFor(el: Element): { x: number; y: number } {
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.left + Math.min(24, r.width / 2)), y: Math.round(r.top + Math.min(r.height, 28)) };
}
