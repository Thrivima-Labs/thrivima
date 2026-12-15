/**
 * Tab groups in the element strip (R5F-26): tabs that carry a `group` (the
 * standard parts library's Components) share one "Standard parts" tab
 * with a menu of its members, where the first of them would be, instead of
 * one tab each, so standard content stays out of the way of the user's own
 * tabs.
 */
export interface GroupableTab { id: string; name: string; group?: string }

export type StripEntry<T extends GroupableTab> =
  | { type: "tab"; id: string; tab: T }
  | { type: "group"; id: string; name: string; tabs: T[]; active: T | null };

export const groupId = (name: string) => `group:${name}`;

/** The strip's entries in tab order: ungrouped tabs, and each group once, at its first member. */
export function stripEntries<T extends GroupableTab>(tabs: readonly T[], activeId: string | null): StripEntry<T>[] {
  const out: StripEntry<T>[] = [];
  const groups = new Map<string, Extract<StripEntry<T>, { type: "group" }>>();
  for (const t of tabs) {
    if (!t.group) {
      out.push({ type: "tab", id: t.id, tab: t });
      continue;
    }
    let g = groups.get(t.group);
    if (!g) {
      g = { type: "group", id: groupId(t.group), name: t.group, tabs: [], active: null };
      groups.set(t.group, g);
      out.push(g);
    }
    g.tabs.push(t);
    if (t.id === activeId) g.active = t;
  }
  return out;
}

/** A standard parts library Component (tagged in `collections.library.meta`; R5-E's plan.ts). */
export function isLibraryTab(t: { kind: { type: string } }): boolean {
  const meta = (t.kind as { collections?: Record<string, Record<string, unknown>> }).collections?.library?.meta as { family?: unknown } | undefined;
  return t.kind.type === "part_studio" && typeof meta?.family === "string";
}
