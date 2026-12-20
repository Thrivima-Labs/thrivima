/**
 * The Document navigator's groups (docs/design/IA.md section 4, "the
 * navigator"): the elements of a document sorted into what the work is, in a
 * fixed order, each keeping the document's own order inside its group.
 *
 * Two groups hold content that is not the person's own work: what an import
 * made, and the standard parts library. They sit last and start folded, so a
 * robot arm's 85 imported parts do not bury the drawing being worked on.
 * Pure, so vitest covers it without the kernel.
 */
import type { TabKindType } from "./tabs";

export type NavGroupId = "components" | "assemblies" | "simulations" | "canvases" | "drawings" | "boms" | "code" | "manufacture" | "imported" | "library";

export interface NavGroupDef {
  id: NavGroupId;
  /** The group's heading. */
  label: string;
  /** Starts folded the first time a document is opened. */
  folded: boolean;
}

export const NAV_GROUPS: readonly NavGroupDef[] = [
  { id: "components", label: "Components", folded: false },
  { id: "assemblies", label: "Assemblies", folded: false },
  { id: "simulations", label: "Simulations", folded: false },
  { id: "canvases", label: "Canvases", folded: false },
  { id: "drawings", label: "Drawings", folded: false },
  { id: "boms", label: "Bills of materials", folded: false },
  { id: "code", label: "Code", folded: false },
  { id: "manufacture", label: "Manufacture", folded: false },
  { id: "imported", label: "Imported", folded: true },
  { id: "library", label: "Standard parts", folded: true },
];

export interface NavInput {
  id: string;
  kind: TabKindType;
  /** A standard parts library Component (tabGroups.ts isLibraryTab). */
  library?: boolean;
  /** A Component that holds an import feature: what a STEP or other file import made. */
  imported?: boolean;
}

const BY_KIND: Record<TabKindType, NavGroupId> = {
  part_studio: "components",
  assembly: "assemblies",
  sim: "simulations",
  canvas: "canvases",
  drawing: "drawings",
  bom: "boms",
  scad: "code",
  cam: "manufacture",
};

export function navGroupOf(t: NavInput): NavGroupId {
  if (t.library) return "library";
  if (t.imported) return "imported";
  return BY_KIND[t.kind] ?? "components";
}

export interface NavGroup<T> extends NavGroupDef {
  items: T[];
}

/** The non-empty groups in their fixed order; `tabs` in document order, kept inside each group. */
export function navGroups<T extends NavInput>(tabs: readonly T[]): NavGroup<T>[] {
  const by = new Map<NavGroupId, T[]>();
  for (const t of tabs) {
    const g = navGroupOf(t);
    const list = by.get(g);
    if (list) list.push(t);
    else by.set(g, [t]);
  }
  return NAV_GROUPS.flatMap((def) => {
    const items = by.get(def.id);
    return items ? [{ ...def, items }] : [];
  });
}

/**
 * Where moving `id` by one place within its group lands it in the whole document's order: the index of the
 * neighbour it swaps with, or null at the group's edge. Elements of other groups in between keep their places.
 */
export function moveWithinGroup<T extends NavInput>(tabs: readonly T[], id: string, by: -1 | 1): number | null {
  const at = tabs.findIndex((t) => t.id === id);
  if (at < 0) return null;
  const g = navGroupOf(tabs[at]);
  for (let i = at + by; i >= 0 && i < tabs.length; i += by) if (navGroupOf(tabs[i]) === g) return i;
  return null;
}

/** A Component made by an import: it holds an `import` feature. */
export function isImportedTab(t: { kind: { type: string } }): boolean {
  const k = t.kind as { type: string; features?: Record<string, { kind?: unknown }> };
  return k.type === "part_studio" && !!k.features && Object.values(k.features).some((f) => f?.kind === "import");
}
