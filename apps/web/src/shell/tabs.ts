/**
 * Element-tab bookkeeping shared by both document pages: new tabs, copies,
 * names and order keys. Pure (the order-key function is passed in), so
 * vitest covers it without the WASM kernel.
 */
import type { Tab, TabKind } from "../doc/types";

export type TabKindType = TabKind["type"];

/** Builds an order key strictly between `a` and `b` (null: open end); gc-core's fractional keys. */
export type OrderBetween = (a: string | null, b: string | null) => string;

/** Two tabs made in the same millisecond must still get different ids (create_tab rejects a duplicate). */
export function newTabId(kind: TabKindType, now = Date.now(), rand = Math.random): string {
  const prefix = kind === "part_studio" ? "ps" : kind;
  return `${prefix}${now.toString(36)}${Math.floor(rand() * 36 ** 4).toString(36).padStart(4, "0")}`;
}

export function emptyTabKind(kind: TabKindType): TabKind {
  switch (kind) {
    case "part_studio":
      return { type: "part_studio", variables: {}, features: {} };
    case "scad":
      return { type: "scad", source: "// OpenSCAD\n" };
    default:
      return { type: kind, collections: {} };
  }
}

/** "Component 2", "model2.scad": the next number after the tabs of that kind. */
export function defaultTabName(kind: TabKindType, tabs: readonly Pick<Tab, "name" | "kind">[]): string {
  const n = tabs.filter((t) => t.kind.type === kind).length + 1;
  const base = {
    part_studio: `Component ${n}`,
    scad: `model${n}.scad`,
    assembly: `Assembly ${n}`,
    bom: `BOM ${n}`,
    drawing: `Drawing ${n}`,
    cam: `Manufacture ${n}`,
    sim: `Simulation ${n}`,
    canvas: `Canvas ${n}`,
  }[kind];
  return uniqueName(base, tabs.map((t) => t.name), kind === "scad" ? ".scad" : "");
}

/** `name`, or `name 2`, `name 3`… when taken; a suffix such as ".scad" stays at the end. */
export function uniqueName(name: string, taken: readonly string[], suffix = ""): string {
  const used = new Set(taken);
  if (!used.has(name)) return name;
  const stem = suffix && name.endsWith(suffix) ? name.slice(0, -suffix.length) : name;
  const tail = suffix && name.endsWith(suffix) ? suffix : "";
  for (let i = 2; ; i++) {
    const candidate = `${stem} ${i}${tail}`;
    if (!used.has(candidate)) return candidate;
  }
}

/** "Component 1 copy", then "Component 1 copy 2"; "bracket.scad" becomes "bracket copy.scad". */
export function copyName(name: string, taken: readonly string[]): string {
  const ext = /\.scad$/i.exec(name)?.[0] ?? "";
  const stem = ext ? name.slice(0, -ext.length) : name;
  return uniqueName(`${stem} copy${ext}`, taken, ext);
}

/** A new tab of `kind` after the last one. */
export function newTab(kind: TabKindType, tabs: readonly Tab[], between: OrderBetween): Tab {
  return {
    id: newTabId(kind),
    name: defaultTabName(kind, tabs),
    order: between(tabs.at(-1)?.order ?? null, null),
    kind: emptyTabKind(kind),
  };
}

/** A copy of `tab` (same content, new id and name) placed right after it. `tabs` is in order. */
export function duplicateTab(tab: Tab, tabs: readonly Tab[], between: OrderBetween): Tab {
  const i = tabs.findIndex((t) => t.id === tab.id);
  const next = i >= 0 ? (tabs[i + 1] ?? null) : null;
  return {
    id: newTabId(tab.kind.type),
    name: copyName(tab.name, tabs.map((t) => t.name)),
    order: between(tab.order, next?.order ?? null),
    kind: structuredClone(tab.kind),
  };
}

/**
 * The order key that puts tab `id` at position `index` of the final order
 * (`tabs` in order, including `id`), or null when that is where it already is.
 */
export function moveOrderKey(tabs: readonly Pick<Tab, "id" | "order">[], id: string, index: number, between: OrderBetween): string | null {
  const from = tabs.findIndex((t) => t.id === id);
  if (from < 0) return null;
  const rest = tabs.filter((t) => t.id !== id);
  const to = Math.max(0, Math.min(Math.round(index), rest.length));
  if (to === from) return null;
  return between(rest[to - 1]?.order ?? null, rest[to]?.order ?? null);
}

/** The tab to show after `id` closes: the one to its right, else to its left. */
export function neighbourTab<T extends { id: string }>(tabs: readonly T[], id: string): T | null {
  const i = tabs.findIndex((t) => t.id === id);
  if (i < 0) return null;
  return tabs[i + 1] ?? tabs[i - 1] ?? null;
}
