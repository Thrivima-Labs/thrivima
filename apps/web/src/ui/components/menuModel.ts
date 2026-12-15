/**
 * The menu item model shared by Menu and ContextMenu, and the pure helpers
 * that turn a flat item list into what the renderer draws. No React here, so
 * vitest covers it in Node.
 */
import type { ReactNode } from "react";
import type { IconComponent } from "../icons/types";
import type { DisabledProps } from "./inactive";

/*
 * Every item that can be disabled says why (DisabledProps): `disabledReason`
 * is shown in a tooltip on the item, which stays focusable so keyboard users
 * get it too.
 */

export type MenuActionItem = {
  kind?: "item";
  id?: string;
  label: string;
  icon?: IconComponent;
  shortcut?: string;
  danger?: boolean;
  onSelect: () => void;
} & DisabledProps;

export type MenuCheckboxItem = {
  kind: "checkbox";
  id?: string;
  label: string;
  checked: boolean;
  shortcut?: string;
  onCheckedChange: (v: boolean) => void;
  /** Shift-, Ctrl- or Cmd-choosing it leaves the menu open, for choosing several. */
  multi?: boolean;
  /** A click or Space leaves the menu open, to tick several (a selection field's list); Enter still closes it. */
  stay?: boolean;
  /** The row became (true) or stopped being (false) the highlighted one, by pointer or arrow keys: a list of model references lights the one meant. */
  onHighlight?: (on: boolean) => void;
  /** Drawn quieter: a row that can still be ticked but is rarely the one meant (a region another feature already used). */
  muted?: boolean;
  /** Alt-choosing the row does this instead of toggling it (a path list's Alt+click takes the curve's whole chain). */
  onAlt?: () => void;
} & DisabledProps;

export type MenuRadioItem = {
  kind: "radio";
  id?: string;
  label: string;
  value: string;
  /** Consecutive radio items with the same group form one radio group. */
  group: string;
  checked: boolean;
  onSelect: () => void;
} & DisabledProps;

export interface MenuSubmenuItem {
  kind: "submenu";
  id?: string;
  label: string;
  icon?: IconComponent;
  items: MenuItem[];
}

export interface MenuSeparatorItem {
  kind: "separator";
}

export interface MenuLabelItem {
  kind: "label";
  label: string;
}

/**
 * An identity row at the top of a menu: who is signed in, what was
 * right-clicked. Not focusable, and kept even when no items follow it.
 */
export interface MenuHeaderItem {
  kind: "header";
  title: string;
  subtitle?: string;
  /** An Avatar, or an icon for an object ("Extrude 1" with its glyph). */
  leading?: ReactNode;
}

export type MenuItem = MenuActionItem | MenuCheckboxItem | MenuRadioItem | MenuSubmenuItem | MenuSeparatorItem | MenuLabelItem | MenuHeaderItem;

/** A list, or a function called each time the menu opens so labels and enabled states are current. */
export type MenuItemsSource = MenuItem[] | (() => MenuItem[]);

export type MenuEntry =
  | { type: "item"; key: string; item: MenuActionItem }
  | { type: "checkbox"; key: string; item: MenuCheckboxItem }
  | { type: "radio-group"; key: string; group: string; value: string; items: MenuRadioItem[] }
  | { type: "submenu"; key: string; item: MenuSubmenuItem }
  | { type: "separator"; key: string }
  | { type: "label"; key: string; item: MenuLabelItem }
  | { type: "header"; key: string; item: MenuHeaderItem };

export interface MenuModel {
  entries: MenuEntry[];
  /** Reserve the leading 16 px column (icons, check marks, radio dots) so labels line up. */
  indicatorColumn: boolean;
}

export function resolveMenuItems(source: MenuItemsSource): MenuItem[] {
  return typeof source === "function" ? source() : source;
}

/**
 * Builds the render model for one menu level:
 * - separators never lead, trail or repeat, so conditional items can be
 *   concatenated freely;
 * - a label with nothing after it before the next separator is dropped (a
 *   header stays: it says whose menu it is);
 * - consecutive radio items of one group become one radio group whose value
 *   is the checked item's value ("" when none is checked);
 * - keys are stable and unique (id, else kind and label, with a suffix on clashes).
 */
export function buildMenuModel(items: readonly MenuItem[]): MenuModel {
  const entries: MenuEntry[] = [];
  const used = new Map<string, number>();
  const keyFor = (base: string) => {
    const n = used.get(base) ?? 0;
    used.set(base, n + 1);
    return n ? `${base}#${n}` : base;
  };
  let indicatorColumn = false;

  for (const item of items) {
    switch (item.kind) {
      case "separator":
        if (entries.length && entries[entries.length - 1].type !== "separator") entries.push({ type: "separator", key: keyFor("separator") });
        break;
      case "label":
        entries.push({ type: "label", key: keyFor(`label:${item.label}`), item });
        break;
      case "header":
        entries.push({ type: "header", key: keyFor(`header:${item.title}`), item });
        break;
      case "checkbox":
        indicatorColumn = true;
        entries.push({ type: "checkbox", key: keyFor(item.id ?? `checkbox:${item.label}`), item });
        break;
      case "radio": {
        indicatorColumn = true;
        const last = entries[entries.length - 1];
        if (last?.type === "radio-group" && last.group === item.group) {
          last.items.push(item);
          if (item.checked && !last.value) last.value = item.value;
        } else {
          entries.push({ type: "radio-group", key: keyFor(`radio:${item.group}`), group: item.group, value: item.checked ? item.value : "", items: [item] });
        }
        break;
      }
      case "submenu":
        if (item.icon) indicatorColumn = true;
        entries.push({ type: "submenu", key: keyFor(item.id ?? `submenu:${item.label}`), item });
        break;
      default:
        if (item.icon) indicatorColumn = true;
        entries.push({ type: "item", key: keyFor(item.id ?? `item:${item.label}`), item });
    }
  }

  // Drop labels that head nothing, then separators left at the ends.
  const pruned = entries.filter((e, i) => e.type !== "label" || (i + 1 < entries.length && entries[i + 1].type !== "separator" && entries[i + 1].type !== "label"));
  const out: MenuEntry[] = [];
  for (const e of pruned) {
    if (e.type === "separator" && (!out.length || out[out.length - 1].type === "separator")) continue;
    out.push(e);
  }
  while (out.length && out[out.length - 1].type === "separator") out.pop();
  return { entries: out, indicatorColumn };
}

/** The radio item a group's value change refers to, ignoring disabled items. */
export function radioForValue(items: readonly MenuRadioItem[], value: string): MenuRadioItem | undefined {
  return items.find((r) => r.value === value && !r.disabled);
}

/** Every leaf action reachable from `items`, depth first: for typeahead, tests and the command palette. */
export function flattenMenuItems(items: readonly MenuItem[]): (MenuActionItem | MenuCheckboxItem | MenuRadioItem)[] {
  const out: (MenuActionItem | MenuCheckboxItem | MenuRadioItem)[] = [];
  for (const item of items) {
    if (item.kind === "submenu") out.push(...flattenMenuItems(item.items));
    else if (item.kind !== "separator" && item.kind !== "label" && item.kind !== "header") out.push(item);
  }
  return out;
}
