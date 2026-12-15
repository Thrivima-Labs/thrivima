/**
 * Part names. The kernel names a body "Part <n>" when it builds it; a name the
 * user gives lives with the part's other properties in
 * `collections.parts[bodyId].name` (partProps.ts), written with `set_entry`
 * like material and colour, so renaming is one undoable op and never
 * rebuilds the geometry.
 *
 * Every consumer that gets bodies from a RegenProvider sees the names
 * (serverRegen applies them), so the Assembly's insert list, the BOM and
 * drawings read the same name as the Parts list.
 */
import type { Document, Op, PartStudio } from "../doc/types";
import { displayPartName, partsMap, PARTS_COLLECTION, serializePartProps, withPartName } from "./partProps";

/** The name the user gave a body, if any. */
export function partNameOf(ps: Pick<PartStudio, "collections">, bodyId: string): string | null {
  return partsMap(ps)[bodyId]?.name ?? null;
}

/**
 * The op that renames a body; an empty name, or the kernel's own name, gives
 * the kernel's name back. Null when nothing would change.
 */
export function renamePartOp(ps: Pick<PartStudio, "collections">, tab: string, bodyId: string, name: string, kernelName?: string): Op | null {
  const cur = partsMap(ps)[bodyId] ?? {};
  const value = serializePartProps(withPartName(cur, name, kernelName));
  if (JSON.stringify(value) === JSON.stringify(serializePartProps(cur))) return null;
  return { op: "set_entry", tab, collection: PARTS_COLLECTION, id: bodyId, value };
}

/** `bodies` with the names the user gave them. */
export function withPartNames<B extends { id: string; name?: string; kernelName?: string }>(bodies: B[], doc: Document | null | undefined, tab: string): B[] {
  const t = doc?.tabs?.[tab];
  if (t?.kind.type !== "part_studio") return bodies;
  const parts = partsMap(t.kind as PartStudio);
  let changed = false;
  const out = bodies.map((b) => {
    const name = parts[b.id]?.name;
    if (!name || name === b.name) return b;
    changed = true;
    // The kernel's name stays beside it: renaming back to it clears the custom name.
    return { ...b, name: displayPartName(b.name, parts[b.id]), kernelName: b.kernelName ?? b.name };
  });
  return changed ? out : bodies;
}
