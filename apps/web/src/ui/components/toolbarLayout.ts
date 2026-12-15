/**
 * The toolbar's overflow algorithm (plan section 2.5), pure so it can be unit
 * tested. A layout is a function of measured widths and the space available,
 * never of what is currently on screen, so the toolbar cannot oscillate at a
 * boundary width.
 *
 * Steps, applied in order until the row fits:
 *   1. drop the labels of tools below priority 1;
 *   2. drop the labels of priority-1 tools, except those that keep theirs
 *      (Sketch, Finish sketch);
 *   3. move whole groups into "More", least important first and, among equals,
 *      rightmost first. A group holding a priority-1 tool never moves;
 *   4. move single tools below priority 1 out of the groups that are left;
 *   5. drop the kept labels;
 *   6. last resort, for rows narrower than the toolbar was designed for:
 *      move priority-1 tools, rightmost first.
 * Steps 1 to 3 are the designed behaviour (1440, 1280 and 1024 px); 4 to 6
 * keep the "never scrolls" promise on tablets and in narrow embeds.
 */

import { disabledOf } from "./inactive";
import type { MenuItem } from "./Menu";
import type { ToolbarGroup, ToolbarItem } from "./Toolbar";

export type ToolbarPriority = 1 | 2 | 3 | 4;

export interface MeasuredItem {
  id: string;
  priority: ToolbarPriority;
  /** Keeps its label until step 5. */
  keepLabel?: boolean;
  /** Width with its label. */
  full: number;
  /** Width without it; equal to `full` when the item cannot drop its label (no icon). */
  compact: number;
  /** False when the item has no menu form, so it can never go into More. Default true. */
  movable?: boolean;
}

export interface MeasuredGroup {
  id: string;
  priority: ToolbarPriority;
  items: MeasuredItem[];
}

export interface LayoutMetrics {
  /** Space between two items of a group. */
  gap: number;
  /** A group separator, margins included. */
  separator: number;
  /** The More button. */
  more: number;
}

export type LayoutStep = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export interface ToolbarLayout {
  /** The last step applied; 0 when everything fits with every label. */
  step: LayoutStep;
  /** Items drawn without their label. */
  compact: ReadonlySet<string>;
  /** Items moved into More. */
  overflow: ReadonlySet<string>;
  /** Width the visible row takes, More included. */
  width: number;
  /** False only when even an empty row with More does not fit. */
  fits: boolean;
}

/** Sub-pixel slack: measured widths are fractional and the browser rounds. */
const EPSILON = 0.5;

export function rowWidth(groups: readonly MeasuredGroup[], compact: ReadonlySet<string>, overflow: ReadonlySet<string>, m: LayoutMetrics): number {
  let width = 0;
  let visibleGroups = 0;
  let moved = false;
  for (const g of groups) {
    let n = 0;
    for (const it of g.items) {
      if (overflow.has(it.id)) {
        moved = true;
        continue;
      }
      width += compact.has(it.id) ? it.compact : it.full;
      n++;
    }
    if (!n) continue;
    width += m.gap * (n - 1);
    visibleGroups++;
  }
  width += m.separator * Math.max(0, visibleGroups - 1);
  if (moved) width += m.more + (visibleGroups ? m.separator : 0);
  return width;
}

/** `available` is null before the row has been measured: show everything, collapse nothing. */
export function layoutToolbar(groups: readonly MeasuredGroup[], available: number | null, m: LayoutMetrics): ToolbarLayout {
  const compact = new Set<string>();
  const overflow = new Set<string>();
  const width = () => rowWidth(groups, compact, overflow, m);
  const fits = () => available == null || width() <= available + EPSILON;
  const result = (step: LayoutStep): ToolbarLayout => ({ step, compact, overflow, width: width(), fits: fits() });

  if (fits()) return result(0);

  const items = groups.flatMap((g, gi) => g.items.map((it, ii) => ({ it, gi, ii })));
  const canCompact = (it: MeasuredItem) => it.compact < it.full;

  // 1. Labels go from every tool below priority 1.
  for (const { it } of items) if (it.priority >= 2 && canCompact(it)) compact.add(it.id);
  if (fits()) return result(1);

  // 2. Then from priority-1 tools, except the few that keep theirs.
  for (const { it } of items) if (it.priority === 1 && !it.keepLabel && canCompact(it)) compact.add(it.id);
  if (fits()) return result(2);

  // 3. Whole groups move into More.
  const groupOrder = groups
    .map((g, gi) => ({ g, gi }))
    .filter(({ g }) => g.items.length > 0 && g.priority >= 2 && g.items.every((it) => it.priority >= 2 && it.movable !== false))
    .sort((a, b) => b.g.priority - a.g.priority || b.gi - a.gi);
  for (const { g } of groupOrder) {
    for (const it of g.items) overflow.add(it.id);
    if (fits()) return result(3);
  }

  // 4. Single tools below priority 1, least important first, rightmost first.
  const singles = items
    .filter(({ it }) => it.priority >= 2 && it.movable !== false && !overflow.has(it.id))
    .sort((a, b) => b.it.priority - a.it.priority || b.gi - a.gi || b.ii - a.ii);
  for (const { it } of singles) {
    overflow.add(it.id);
    if (fits()) return result(4);
  }

  // 5. Kept labels go too.
  for (const { it } of items) if (canCompact(it)) compact.add(it.id);
  if (fits()) return result(5);

  // 6. Priority-1 tools, rightmost first.
  const last = items.filter(({ it }) => it.movable !== false && !overflow.has(it.id)).reverse();
  for (const { it } of last) {
    overflow.add(it.id);
    if (fits()) return result(6);
  }
  return result(6);
}

// ------------------------------------------------------------ menu forms

export type PlainMenuItem = Extract<MenuItem, { onSelect: () => void; kind?: "item" }>;

const isPlain = (m: MenuItem): m is PlainMenuItem => m.kind === undefined || m.kind === "item";

/** How a split remembers a member: its id, else its label. */
export const memberKey = (m: { id?: string; label: string }): string => m.id ?? m.label;

/** The item itself as a menu entry; a split's default member. */
function asMember(item: ToolbarItem): PlainMenuItem {
  return {
    id: item.id,
    label: item.label,
    icon: item.icon,
    shortcut: item.shortcut,
    ...disabledOf(item),
    onSelect: () => item.onClick?.(),
  };
}

const isDefaultMember = (item: ToolbarItem, m: PlainMenuItem) => m.id === item.id || m.label === item.label;

/**
 * A split's family as menu entries, the item's own action first when `items`
 * does not list it. `remember` is called with the member a choice ran.
 */
export function splitMenuItems(item: ToolbarItem, remember?: (itemId: string, key: string) => void): MenuItem[] {
  const listed = item.items ?? [];
  const entries = listed.some((m) => isPlain(m) && isDefaultMember(item, m)) ? listed : [asMember(item), ...listed];
  if (!remember || item.remember === false) return entries;
  return entries.map((m) => (isPlain(m) ? { ...m, onSelect: () => { remember(item.id, memberKey(m)); m.onSelect(); } } : m));
}

/** The member a split's main button shows and runs: the remembered one, else the default. */
export function splitCurrent(item: ToolbarItem, remembered: string | null | undefined): PlainMenuItem {
  const members = splitMenuItems(item).filter(isPlain);
  const found = item.remember !== false && remembered != null ? members.find((m) => memberKey(m) === remembered) : undefined;
  return found ?? members.find((m) => isDefaultMember(item, m)) ?? asMember(item);
}

/** One toolbar item as it appears in More. Custom items without onClick or items have no menu form. */
export function itemMenuForm(item: ToolbarItem, remember?: (itemId: string, key: string) => void): MenuItem[] {
  switch (item.kind) {
    case "split":
      // Flattened: the family reads better as rows than behind a second level.
      return splitMenuItems(item, remember);
    case "menu":
      return [{ kind: "submenu", id: item.id, label: item.label, icon: item.icon, items: item.items ?? [] }];
    case "custom":
      if (item.items?.length) return [{ kind: "submenu", id: item.id, label: item.label, icon: item.icon, items: item.items }];
      if (!item.onClick) return [];
      break;
  }
  if (item.pressed !== undefined) {
    const run = item.onClick;
    return [{ kind: "checkbox", id: item.id, label: item.label, checked: item.pressed, shortcut: item.shortcut, ...disabledOf(item), onCheckedChange: () => run?.() }];
  }
  return [asMember(item)];
}

export const hasMenuForm = (item: ToolbarItem): boolean => item.kind !== "custom" || !!item.onClick || !!item.items?.length;

/** The More menu: one labelled section per group that lost items, in toolbar order. */
export function overflowMenuItems(groups: readonly ToolbarGroup[], overflow: ReadonlySet<string>, remember?: (itemId: string, key: string) => void): MenuItem[] {
  const out: MenuItem[] = [];
  for (const g of groups) {
    const moved = g.items.filter((it) => overflow.has(it.id));
    const entries = moved.flatMap((it) => itemMenuForm(it, remember));
    if (!entries.length) continue;
    if (out.length) out.push({ kind: "separator" });
    out.push({ kind: "label", label: g.label }, ...entries);
  }
  return out;
}
