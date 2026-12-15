/**
 * The feature list's rows when it has folders (ai-core featureFolders.ts).
 * Features keep their rebuild order; a folder takes the place of its first
 * member and lists its members inside, also in rebuild order, so it can
 * gather features from all over the history. An empty folder goes at the end,
 * ready to drop features into.
 *
 * The rollback bar follows the row of the last feature that rebuilds: inside
 * an open folder, after a closed one, or at the top. Rows after the bar in
 * rebuild order are greyed wherever they are drawn.
 */
import type { FeatureFolder } from "@graphicad/ai-core";
import type { Feature } from "../doc/types";

export interface Indexed {
  f: Feature;
  /** Rebuild index. */
  i: number;
}

export type TreeItem = { type: "feature"; f: Feature; i: number } | { type: "folder"; id: string; folder: FeatureFolder; members: Indexed[] };

export function folderLayout(features: readonly Feature[], folders: Record<string, FeatureFolder>, folderOf: ReadonlyMap<string, string>): TreeItem[] {
  const items: TreeItem[] = [];
  const open = new Map<string, Extract<TreeItem, { type: "folder" }>>();
  features.forEach((f, i) => {
    const id = folderOf.get(f.id);
    const folder = id ? folders[id] : undefined;
    if (!id || !folder) {
      items.push({ type: "feature", f, i });
      return;
    }
    let item = open.get(id);
    if (!item) {
      item = { type: "folder", id, folder, members: [] };
      open.set(id, item);
      items.push(item);
    }
    item.members.push({ f, i });
  });
  const empty = Object.keys(folders)
    .filter((id) => !open.has(id))
    .sort((a, b) => folders[a].name.localeCompare(folders[b].name, undefined, { numeric: true }));
  for (const id of empty) items.push({ type: "folder", id, folder: folders[id], members: [] });
  return items;
}

/** Where the rollback bar goes: before everything, after a top-level row, or inside an open folder after a member. */
export type BarSpot = { at: "top" } | { at: "end" } | { at: "after"; key: string } | { at: "in"; folder: string; after: string };

export function barSpot(items: readonly TreeItem[], index: number, last: number, isOpen: (folder: string) => boolean): BarSpot {
  if (index < 0) return { at: "top" };
  if (index >= last) return { at: "end" };
  for (const it of items) {
    if (it.type === "feature") {
      if (it.i === index) return { at: "after", key: `feature:${it.f.id}` };
    } else {
      const m = it.members.find((x) => x.i === index);
      if (m) return isOpen(it.id) ? { at: "in", folder: it.id, after: `feature:${m.f.id}` } : { at: "after", key: `folder:${it.id}` };
    }
  }
  return { at: "end" };
}
