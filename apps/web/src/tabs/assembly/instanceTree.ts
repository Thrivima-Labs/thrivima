/**
 * The Instances list as rows, for a list that only renders what is on screen
 * (F21: an imported robot arm has 266 instances and 122 folders). Pure, so the
 * rules are unit-tested in Node.
 *
 * - Folders (imported sub-assemblies) nest and start closed.
 * - Copies of one part in the same place collapse into one "repeat" row,
 *   "Pan Head Screw … ×45", so fasteners do not swamp the tree.
 * - The "links" view lists rigid groups at the top level (Fusion's rigid
 *   groups, shown as the links a robot is made of) and what is in none.
 * - Typing filters by instance or folder name and opens what matches.
 */
import { displayName, type Folder, type Instance } from "./model";

export interface RigidGroup {
  id: string;
  name: string;
  instances: string[];
  suppressed?: boolean;
}

interface RowBase {
  /** Stable across renders and unique in the list. */
  key: string;
  depth: number;
}
export interface FolderRow extends RowBase {
  kind: "folder" | "group" | "loose";
  id: string;
  name: string;
  /** Every instance under it, nested folders included. */
  instanceIds: string[];
  expanded: boolean;
}
export interface RepeatRow extends RowBase {
  kind: "repeat";
  name: string;
  instanceIds: string[];
  expanded: boolean;
}
export interface InstanceRow extends RowBase {
  kind: "instance";
  instance: Instance;
  /** A sub-assembly's row: whether its children are listed under it. */
  sub?: { expanded: boolean };
}
/** A child (at any depth) of a sub-assembly instance: listed under it, with its own eye. */
export interface SubChildRow extends RowBase {
  kind: "subchild";
  /** The sub-assembly instance it belongs to. */
  instanceId: string;
  /** Instance ids from the sub-assembly down to it ("arm/servo"). */
  path: string;
  name: string;
  child: "part" | "assembly";
  /** Hidden in this use of the sub-assembly (or by a sub-assembly above it). */
  hidden: boolean;
}
export type TreeRow = FolderRow | RepeatRow | InstanceRow | SubChildRow;

export interface TreeInput {
  instances: readonly Instance[];
  folders: Record<string, Folder>;
  groups: readonly RigidGroup[];
  view: "folders" | "links";
  /** Keys of the folder, group and repeat rows the user opened or closed (flipped from their default). */
  expanded: ReadonlySet<string>;
  /** Folders and groups start open (a small assembly lists everything, as it always has). Repeats always start closed. */
  foldersOpen?: boolean;
  filter?: string;
  /** Fewer copies than this stay separate rows. */
  repeatMin?: number;
  /**
   * A sub-assembly instance's children, nearest first (subassembly.ts), once loaded. Its row opens with key
   * `s:<instance>` (closed by default) to list them, each with the depth it has in the sub-assembly.
   */
  subChildren?: (instanceId: string) => readonly { path: string; name: string; depth: number; kind: "part" | "assembly" }[] | undefined;
}

/** The part an instance shows: copies share it (linked parts include document and version so distinct external parts never collapse). */
export const sourceKey = (i: Instance) =>
  i.source.version !== undefined && i.source.document
    ? `x:${i.source.document}@${i.source.version ?? "workspace"}/${i.source.tab}:${i.source.part}:${i.source.configuration ?? ""}`
    : `${i.source.tab}:${i.source.part}:${i.source.configuration ?? ""}`;

/** "Pan Head Screw (12)" → "Pan Head Screw": the name copies share. */
export const baseName = (name: string) => displayName(name).replace(/ \(\d+\)$/, "");

const byName = (a: Instance, b: Instance) => displayName(a.name).localeCompare(displayName(b.name), undefined, { numeric: true });

/** Rows of the list, top to bottom, of everything that is open. */
export function buildTree(input: TreeInput): TreeRow[] {
  const { instances, folders, groups, view, expanded } = input;
  const repeatMin = input.repeatMin ?? 3;
  const needle = (input.filter ?? "").trim().toLowerCase();
  const out: TreeRow[] = [];
  const folderOpen = (key: string) => !!needle || (expanded.has(key) ? !input.foldersOpen : !!input.foldersOpen);
  /** An instance row, and a sub-assembly's children under it while it is open. */
  const pushInstance = (i: Instance, depth: number) => {
    if (i.kind !== "assembly") {
      out.push({ kind: "instance", key: `i:${i.id}`, depth, instance: i });
      return;
    }
    const key = `s:${i.id}`;
    const open = expanded.has(key);
    out.push({ kind: "instance", key: `i:${i.id}`, depth, instance: i, sub: { expanded: open } });
    if (!open) return;
    const hidden = i.hidden_children ?? [];
    for (const c of input.subChildren?.(i.id) ?? []) {
      const off = hidden.some((h) => c.path === h || c.path.startsWith(`${h}/`));
      out.push({ kind: "subchild", key: `c:${i.id}/${c.path}`, depth: depth + 1 + c.depth, instanceId: i.id, path: c.path, name: c.name, child: c.kind, hidden: off });
    }
  };

  // Instances in one container, with repeats collapsed. A filter keeps a container's instances when its own name matched.
  const emit = (list: Instance[], depth: number, parentKey: string, keepAll: boolean) => {
    const shown = needle && !keepAll ? list.filter((i) => displayName(i.name).toLowerCase().includes(needle)) : list;
    const bySource = new Map<string, Instance[]>();
    for (const i of shown) {
      const k = sourceKey(i);
      bySource.set(k, [...(bySource.get(k) ?? []), i]);
    }
    const done = new Set<string>();
    for (const i of [...shown].sort(byName)) {
      const k = sourceKey(i);
      const copies = bySource.get(k)!;
      if (copies.length < repeatMin) {
        pushInstance(i, depth);
        continue;
      }
      if (done.has(k)) continue;
      done.add(k);
      const key = `r:${parentKey}/${k}`;
      // A filter opens what it found.
      const open = expanded.has(key) || !!needle;
      out.push({ kind: "repeat", key, depth, name: baseName(copies[0].name), instanceIds: copies.map((c) => c.id), expanded: open });
      if (open) for (const c of copies.sort(byName)) pushInstance(c, depth + 1);
    }
  };

  if (view === "links" && groups.length) {
    const inGroup = new Map<string, string>();
    for (const g of groups) for (const id of g.instances) if (!inGroup.has(id)) inGroup.set(id, g.id);
    const byId = new Map(instances.map((i) => [i.id, i]));
    const sorted = [...groups].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    const loose = instances.filter((i) => !inGroup.has(i.id));
    const container = (kind: "group" | "loose", id: string, name: string, members: Instance[]) => {
      if (!members.length) return;
      const nameHit = !!needle && name.toLowerCase().includes(needle);
      if (needle && !nameHit && !members.some((i) => displayName(i.name).toLowerCase().includes(needle))) return;
      const key = `${kind === "group" ? "g" : "l"}:${id}`;
      const open = folderOpen(key);
      out.push({ kind, key, depth: 0, id, name, instanceIds: members.map((m) => m.id), expanded: open });
      if (open) emit(members, 1, key, nameHit);
    };
    for (const g of sorted) container("group", g.id, g.name, g.instances.flatMap((id) => (inGroup.get(id) === g.id && byId.get(id) ? [byId.get(id)!] : [])));
    container("loose", "loose", "Not in a link", loose);
    return out;
  }

  // Folders view: instances at the top level first, then folders (as the list has always read).
  const inFolder = new Map<string, Instance[]>();
  const top: Instance[] = [];
  for (const i of instances) {
    if (i.folder && folders[i.folder]) inFolder.set(i.folder, [...(inFolder.get(i.folder) ?? []), i]);
    else top.push(i);
  }
  const children = new Map<string | undefined, Folder[]>();
  for (const f of Object.values(folders)) {
    const parent = f.parent && folders[f.parent] ? f.parent : undefined;
    children.set(parent, [...(children.get(parent) ?? []), f]);
  }
  for (const list of children.values()) list.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const all = new Map<string, string[]>();
  const collect = (f: Folder, seen: Set<string>): string[] => {
    if (all.has(f.id)) return all.get(f.id)!;
    // A folder that is its own ancestor (a damaged document) stops here rather than looping.
    if (seen.has(f.id)) return [];
    seen.add(f.id);
    const ids = [...(inFolder.get(f.id) ?? []).map((i) => i.id), ...(children.get(f.id) ?? []).flatMap((c) => collect(c, seen))];
    all.set(f.id, ids);
    return ids;
  };
  const names = new Map(instances.map((i) => [i.id, displayName(i.name).toLowerCase()]));
  const subfolderHit = (f: Folder, seen: Set<string>): boolean => {
    if (seen.has(f.id)) return false;
    seen.add(f.id);
    return (children.get(f.id) ?? []).some((c) => c.name.toLowerCase().includes(needle) || subfolderHit(c, seen));
  };
  const folderRows = (f: Folder, depth: number, keepAll: boolean, seen: Set<string>) => {
    if (seen.has(f.id)) return;
    seen.add(f.id);
    const ids = collect(f, new Set());
    if (!ids.length) return;
    const nameHit = keepAll || (!!needle && f.name.toLowerCase().includes(needle));
    if (needle && !nameHit && !ids.some((id) => names.get(id)!.includes(needle)) && !subfolderHit(f, new Set())) return;
    const key = `f:${f.id}`;
    const open = folderOpen(key);
    out.push({ kind: "folder", key, depth, id: f.id, name: f.name, instanceIds: ids, expanded: open });
    if (!open) return;
    for (const c of children.get(f.id) ?? []) folderRows(c, depth + 1, nameHit, seen);
    emit(inFolder.get(f.id) ?? [], depth + 1, key, nameHit);
  };
  emit(top, 0, "top", false);
  const seen = new Set<string>();
  for (const f of children.get(undefined) ?? []) folderRows(f, 0, false, seen);
  return out;
}

/** The instances a row stands for. */
export const rowInstances = (r: TreeRow): string[] => (r.kind === "instance" ? [r.instance.id] : r.kind === "subchild" ? [r.instanceId] : r.instanceIds);

/**
 * The keys to open so `id` shows in the list: its folders (or its group) and
 * its repeat row. Used when a part picked in the view is in a closed folder.
 */
export function revealKeys(id: string, input: Omit<TreeInput, "expanded" | "filter">): string[] {
  const inst = input.instances.find((i) => i.id === id);
  if (!inst) return [];
  const keys: string[] = [];
  let parentKey = "top";
  if (input.view === "links" && input.groups.length) {
    const g = input.groups.find((x) => x.instances.includes(id));
    parentKey = g ? `g:${g.id}` : "l:loose";
    keys.push(parentKey);
  } else if (inst.folder && input.folders[inst.folder]) {
    const chain: string[] = [];
    const seen = new Set<string>();
    for (let f: Folder | undefined = input.folders[inst.folder]; f && !seen.has(f.id); f = f.parent ? input.folders[f.parent] : undefined) {
      seen.add(f.id);
      chain.push(`f:${f.id}`);
    }
    keys.push(...chain);
    parentKey = `f:${inst.folder}`;
  }
  // A repeat only exists when there are enough copies beside it.
  keys.push(`r:${parentKey}/${sourceKey(inst)}`);
  return keys;
}

/** Shift-click: every instance on the rows from the anchor row to the clicked one. */
export function rangeSelection(rows: readonly TreeRow[], anchorKey: string, key: string): string[] {
  const a = rows.findIndex((r) => r.key === anchorKey);
  const b = rows.findIndex((r) => r.key === key);
  if (a < 0 || b < 0) return b >= 0 ? rowInstances(rows[b]) : [];
  const [lo, hi] = a < b ? [a, b] : [b, a];
  const out = new Set<string>();
  for (let k = lo; k <= hi; k++) for (const id of rowInstances(rows[k])) out.add(id);
  return [...out];
}
