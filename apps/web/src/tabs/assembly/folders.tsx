/**
 * The Instances list with folders: imported sub-assemblies group their
 * instances under a folder row. Instances without a folder stay at the top,
 * as before, so an assembly without folders lists exactly as it did.
 */
import { Folder as FolderIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Badge } from "../../ui";
import type { Folder, Instance } from "./model";

export function listInFolders(instances: readonly Instance[], folders: Record<string, Folder>, row: (i: Instance) => ReactNode): ReactNode[] {
  if (!Object.keys(folders).length) return instances.map(row);
  const inFolder = new Map<string, Instance[]>();
  const top: Instance[] = [];
  for (const i of instances) {
    if (i.folder && folders[i.folder]) {
      const list = inFolder.get(i.folder) ?? [];
      list.push(i);
      inFolder.set(i.folder, list);
    } else top.push(i);
  }
  const children = new Map<string | undefined, Folder[]>();
  for (const f of Object.values(folders)) {
    const parent = f.parent && folders[f.parent] ? f.parent : undefined;
    children.set(parent, [...(children.get(parent) ?? []), f]);
  }
  for (const list of children.values()) list.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const count = (f: Folder, seen = new Set<string>()): number => {
    if (seen.has(f.id)) return 0;
    const next = new Set(seen);
    next.add(f.id);
    return (inFolder.get(f.id)?.length ?? 0) + (children.get(f.id) ?? []).reduce((n, c) => n + count(c, next), 0);
  };
  const folder = (f: Folder, seen = new Set<string>()): ReactNode => {
    if (seen.has(f.id)) return null;
    const n = count(f, seen);
    if (n === 0) return null;
    const next = new Set(seen);
    next.add(f.id);
    return (
      <li key={`folder:${f.id}`} className="dt-folder" data-folder={f.id}>
        <div className="dt-folder-head">
          <FolderIcon size={16} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" className="dt-row-glyph" />
          <span className="ui-truncate">{f.name}</span>
          <Badge size="sm" tone="neutral">{n}</Badge>
        </div>
        <ul className="list dt-list dt-folder-list" aria-label={f.name}>
          {(children.get(f.id) ?? []).map((c) => folder(c, next))}
          {(inFolder.get(f.id) ?? []).map(row)}
        </ul>
      </li>
    );
  };
  return [...top.map(row), ...(children.get(undefined) ?? []).map((f) => folder(f))];
}
