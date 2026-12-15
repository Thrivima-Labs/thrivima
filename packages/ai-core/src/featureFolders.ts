/**
 * Feature folders: named groups of rows in a Component's feature list.
 * TypeScript twin of gc-core folders.rs (keep `folderOf` in step with
 * `PartStudio::folder_of`).
 *
 * A folder only groups rows; it never changes the rebuild order, so it can
 * gather features from anywhere in the history (every sketch, every
 * fillet). Folders live in `collections.feature_folders` and are written
 * with `set_entry`, so undo, merge and collaboration need nothing new:
 *
 *   { name: "Sketches", kind: "sketch", members: ["f2"], exclude: ["f9"] }
 *
 * `members` are filed by hand. `kind` makes the folder collect every feature
 * of that type, also ones added later, except those in `exclude`. A feature
 * is in at most one folder: filing by hand wins over a typed folder, and ties
 * go to the folder with the smaller id.
 *
 * A configuration suppresses a folder with `@folder:<id>.suppressed` (every
 * member; a member's own `@<feature>.suppressed` wins).
 */
import type { Feature, Op, PartStudio } from "./types";
import { orderedFeatures } from "./types";

export const FOLDERS = "feature_folders";
export const FOLDER_KEY_PREFIX = "folder:";

export interface FeatureFolder {
  name: string;
  /** Collect every feature of this type (e.g. "sketch"), also ones added later. */
  kind?: string;
  /** Filed by hand. */
  members?: string[];
  /** Of the type, but taken out of this folder. */
  exclude?: string[];
}

const isFolder = (v: unknown): v is FeatureFolder => !!v && typeof v === "object" && typeof (v as FeatureFolder).name === "string";
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** The folders that parse, by id; an entry that doesn't is skipped. */
export function featureFolders(ps: Pick<PartStudio, "collections">): Record<string, FeatureFolder> {
  const out: Record<string, FeatureFolder> = {};
  for (const [id, v] of Object.entries(ps.collections?.[FOLDERS] ?? {})) {
    if (!isFolder(v)) continue;
    const kind = typeof v.kind === "string" && v.kind ? v.kind : undefined;
    out[id] = { name: v.name, ...(kind ? { kind } : {}), members: strs(v.members), exclude: strs(v.exclude) };
  }
  return out;
}

const byId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Feature id → the id of the folder it is in (gc-core `PartStudio::folder_of`). */
export function folderOf(ps: Pick<PartStudio, "collections" | "features">, folders = featureFolders(ps)): Map<string, string> {
  const out = new Map<string, string>();
  const ids = Object.keys(folders).sort(byId);
  for (const id of ids) for (const m of folders[id].members ?? []) if (ps.features[m] && !out.has(m)) out.set(m, id);
  // Rust walks features in id order; the result is the same in any order, since each feature takes the first folder.
  for (const id of ids) {
    const f = folders[id];
    if (!f.kind) continue;
    for (const feat of Object.values(ps.features)) if (feat.kind === f.kind && !out.has(feat.id) && !(f.exclude ?? []).includes(feat.id)) out.set(feat.id, id);
  }
  return out;
}

/** A folder's features in rebuild order. */
export function folderMembers(ps: PartStudio, folder: string, of = folderOf(ps)): Feature[] {
  return orderedFeatures(ps).filter((f) => of.get(f.id) === folder);
}

/** The configuration override key that suppresses a folder. */
export const folderSuppressKey = (folder: string) => `@${FOLDER_KEY_PREFIX}${folder}.suppressed`;

const entry = (tab: string, id: string, value: FeatureFolder | null): Op => ({ op: "set_entry", tab, collection: FOLDERS, id, value: value && clean(value) });

/** Drops empty lists so stored folders stay small. */
function clean(f: FeatureFolder): FeatureFolder {
  return { name: f.name, ...(f.kind ? { kind: f.kind } : {}), ...(f.members?.length ? { members: f.members } : {}), ...(f.exclude?.length ? { exclude: f.exclude } : {}) };
}

const batch = (ops: Op[]): Op | null => (ops.length === 0 ? null : ops.length === 1 ? ops[0] : { op: "batch", ops });

/** A new folder holding these features (taken out of the folders they were in), as one undo step. */
export function createFolderOp(ps: PartStudio, tab: string, id: string, folder: FeatureFolder): Op {
  const moved = fileOps(ps, tab, [...(folder.members ?? [])], null, { keepTyped: true });
  return batch([...moved, entry(tab, id, folder)])!;
}

/**
 * Files features into `folder`, or takes them out of every folder when
 * `folder` is null: one op, or null when nothing changes.
 */
export function fileFeaturesOp(ps: PartStudio, tab: string, ids: string[], folder: string | null): Op | null {
  return batch(fileOps(ps, tab, ids, folder));
}

function fileOps(ps: PartStudio, tab: string, ids: string[], folder: string | null, opt: { keepTyped?: boolean } = {}): Op[] {
  const folders = featureFolders(ps);
  const next: Record<string, FeatureFolder> = Object.fromEntries(Object.entries(folders).map(([k, f]) => [k, { ...f, members: [...(f.members ?? [])], exclude: [...(f.exclude ?? [])] }]));
  const kinds = new Map(ids.map((id) => [id, ps.features[id]?.kind]));
  for (const [fid, f] of Object.entries(next)) {
    if (fid === folder) continue;
    f.members = (f.members ?? []).filter((m) => !kinds.has(m));
    // A typed folder would take an unfiled feature back: exclude it there.
    if (folder == null && !opt.keepTyped && f.kind) for (const [id, kind] of kinds) if (kind === f.kind && !f.exclude!.includes(id)) f.exclude!.push(id);
  }
  if (folder != null && next[folder]) {
    const t = next[folder];
    for (const id of ids) {
      if (!ps.features[id]) continue;
      if (!t.members!.includes(id)) t.members!.push(id);
      t.exclude = t.exclude!.filter((x) => x !== id);
    }
  }
  const ops: Op[] = [];
  for (const [fid, f] of Object.entries(next)) if (JSON.stringify(clean(f)) !== JSON.stringify(clean(folders[fid]))) ops.push(entry(tab, fid, f));
  return ops;
}

/** Renames a folder, or null when the name is empty or unchanged. */
export function renameFolderOp(ps: PartStudio, tab: string, id: string, name: string): Op | null {
  const f = featureFolders(ps)[id];
  const n = name.trim();
  return f && n && n !== f.name ? entry(tab, id, { ...f, name: n }) : null;
}

/** Removes a folder; its features stay where they are in the list. */
export function ungroupOp(tab: string, ids: string[]): Op | null {
  return batch(ids.map((id) => entry(tab, id, null)));
}

/** "Fillet" → "Fillets", "Linear pattern" → "Linear patterns", "Boss" → "Bosses". */
export function plural(label: string): string {
  if (/(s|x|z|ch|sh)$/i.test(label)) return `${label}es`;
  if (/[^aeiou]y$/i.test(label)) return `${label.slice(0, -1)}ies`;
  return `${label}s`;
}

/**
 * Group by type: one typed folder for every feature type with at least
 * `min` features that no folder collects yet. Each folder also takes the
 * features filed later. One op, or null when there is nothing to group.
 */
export function groupByTypeOp(ps: PartStudio, tab: string, newId: () => string, labelOf: (kind: string) => string, min = 2): Op | null {
  const folders = featureFolders(ps);
  const typed = new Set(Object.values(folders).map((f) => f.kind).filter(Boolean));
  const of = folderOf(ps, folders);
  const count = new Map<string, number>();
  const order: string[] = [];
  for (const f of orderedFeatures(ps)) {
    if (of.has(f.id) || typed.has(f.kind)) continue;
    if (!count.has(f.kind)) order.push(f.kind);
    count.set(f.kind, (count.get(f.kind) ?? 0) + 1);
  }
  const taken = new Set(Object.values(folders).map((f) => f.name.toLowerCase()));
  const ops = order
    .filter((k) => (count.get(k) ?? 0) >= min)
    .map((kind) => {
      let name = plural(labelOf(kind));
      for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${plural(labelOf(kind))} ${n}`;
      taken.add(name.toLowerCase());
      return entry(tab, newId(), { name, kind });
    });
  return batch(ops);
}

/** Suppresses or unsuppresses every member of these folders in the model: one op, or null. */
export function suppressFoldersOp(ps: PartStudio, tab: string, folders: string[], suppressed: boolean): Op | null {
  const of = folderOf(ps);
  const want = new Set(folders);
  return batch(
    orderedFeatures(ps)
      .filter((f) => want.has(of.get(f.id) ?? "") && !!f.suppressed !== suppressed)
      .map((f): Op => ({ op: "set_suppressed", tab, feature: f.id, suppressed })),
  );
}
