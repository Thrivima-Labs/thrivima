/** Local (browser-only) documents, used when no GraphiCAD server is reachable. */
import type { DocSession } from "../../doc/session";
import { type Document, orderedTabs } from "../../doc/types";
import { SAMPLE_ENCLOSURE } from "../../samples";
import { forgetThumbnail } from "../thumbnails";

const INDEX = "graphicad.local.index";
const docKey = (id: string) => `graphicad.local.${id}`;

export interface LocalDocMeta {
  id: string;
  name: string;
  updated: number;
  /** Kept on the home page's Starred list. */
  starred?: boolean;
  /** When it went to the trash; absent while it is not there. */
  trashed?: number | null;
}

/** Every document this browser keeps, the trashed ones too, newest edit first. */
export function listLocalDocs(): LocalDocMeta[] {
  try {
    return (JSON.parse(localStorage.getItem(INDEX) ?? "[]") as LocalDocMeta[]).sort((a, b) => b.updated - a.updated);
  } catch {
    return [];
  }
}

function writeIndex(all: LocalDocMeta[]) {
  try {
    localStorage.setItem(INDEX, JSON.stringify(all));
  } catch {
    /* storage full or blocked: the list keeps its last state */
  }
}

/** Records an edit (name, time); the home page's own marks (star, trash) stay as they were. */
export function touchLocalDoc(meta: LocalDocMeta) {
  const all = listLocalDocs();
  const old = all.find((d) => d.id === meta.id);
  writeIndex([...all.filter((d) => d.id !== meta.id), { ...old, ...meta }]);
}

/** Stars, trashes or restores a document without counting as an edit. */
export function markLocalDoc(id: string, marks: Pick<LocalDocMeta, "starred" | "trashed">) {
  const all = listLocalDocs();
  const old = all.find((d) => d.id === id);
  if (old) writeIndex([...all.filter((d) => d.id !== id), { ...old, ...marks }]);
}

/** Renames a document that is not open (the home page); an open one goes through renameLocalDoc. */
export function renameLocalDocById(id: string, name: string) {
  try {
    const raw = localStorage.getItem(docKey(id));
    if (raw) {
      const stored = JSON.parse(raw) as { doc: Document };
      stored.doc.name = name;
      localStorage.setItem(docKey(id), JSON.stringify(stored));
    }
  } catch {
    /* the index below still renames it in the list */
  }
  const old = listLocalDocs().find((d) => d.id === id);
  if (old) touchLocalDoc({ ...old, name, updated: Date.now() });
}

/** A copy of a document's current state, without its history; returns the copy's id, or null. */
export function duplicateLocalDoc(id: string, name: string): string | null {
  const doc = loadLocalDocument(id);
  if (!doc) return null;
  const copy: Document = { ...doc, id: newLocalId(), name };
  return saveNewLocalDoc(copy);
}

export const newLocalId = () => `local-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** The name the documents list shows, which is the one to show everywhere. */
export function localDocName(id: string): string | null {
  return listLocalDocs().find((d) => d.id === id)?.name ?? null;
}

/**
 * Renames a local document. A document's name is not part of the op log (in
 * server mode it is a PATCH, not an op), and LocalSession has no rename, so
 * the session's own document object takes the name too: its next save then
 * writes the new name instead of the old one.
 */
export function renameLocalDoc(session: DocSession, name: string) {
  const doc = session.doc();
  doc.name = name;
  try {
    const raw = localStorage.getItem(docKey(doc.id));
    if (raw) {
      const stored = JSON.parse(raw) as { doc: Document };
      stored.doc.name = name;
      localStorage.setItem(docKey(doc.id), JSON.stringify(stored));
    }
  } catch {
    /* the index below still renames it in the list */
  }
  touchLocalDoc({ id: doc.id, name, updated: Date.now() });
}

/** Removes a document; the returned function puts it back exactly (the dashboard's Undo). */
export function deleteLocalDoc(id: string): () => void {
  onlyNow.delete(id);
  const meta = listLocalDocs().find((d) => d.id === id);
  let stored: string | null = null;
  let thumb = () => {};
  try {
    stored = localStorage.getItem(docKey(id));
    localStorage.setItem(INDEX, JSON.stringify(listLocalDocs().filter((d) => d.id !== id)));
    localStorage.removeItem(docKey(id));
    thumb = forgetThumbnail(`local:${id}`);
  } catch {
    /* blocked storage: nothing was removed */
  }
  return () => {
    try {
      if (stored != null) localStorage.setItem(docKey(id), stored);
      if (meta) touchLocalDoc(meta);
      thumb();
    } catch {
      /* blocked storage */
    }
  };
}

/**
 * A new document: one Component (F20: OpenSCAD is opt-in), plus an
 * OpenSCAD tab with `withScad`, or the sample's enclosure.scad with `withSample`.
 */
export function newDocument(name: string, withSample = false, withScad = false): Document {
  const ps1 = { id: "ps1", name: "Component 1", order: "V", kind: { type: "part_studio" as const, variables: {}, features: {} } };
  if (!withSample && !withScad) return { id: newLocalId(), name, units: "mm", tabs: { ps1 } };
  return {
    id: newLocalId(),
    name,
    units: "mm",
    tabs: {
      ps1,
      scad1: { id: "scad1", name: withSample ? "enclosure.scad" : "model.scad", order: "k", kind: { type: "scad", source: withSample ? SAMPLE_ENCLOSURE : "// OpenSCAD\ncube(10, center = true);\n" } },
    },
  };
}

/** The home page's Start row: a document with only a Component, or only an OpenSCAD file. */
export function newSingleTabDocument(name: string, kind: "part_studio" | "scad"): Document {
  const tab =
    kind === "part_studio"
      ? { id: "ps1", name: "Component 1", order: "V", kind: { type: "part_studio" as const, variables: {}, features: {} } }
      : { id: "scad1", name: "model.scad", order: "V", kind: { type: "scad" as const, source: "// OpenSCAD\ncube(10, center = true);\n" } };
  return { id: newLocalId(), name, units: "mm", tabs: { [tab.id]: tab } };
}

/** New documents that did not fit in this browser: they open, but only until the page closes (saveNotices.ts says so). */
const onlyNow = new Map<string, Document>();

/** Stores a new document and lists it; returns its id. */
export function saveNewLocalDoc(d: Document): string {
  try {
    localStorage.setItem(docKey(d.id), JSON.stringify({ doc: d, records: [] }));
  } catch {
    onlyNow.set(d.id, d);
  }
  touchLocalDoc({ id: d.id, name: d.name, updated: Date.now() });
  return d.id;
}

export function loadLocalDocument(id: string): Document | null {
  try {
    const raw = localStorage.getItem(docKey(id));
    return raw ? (JSON.parse(raw).doc as Document) : (onlyNow.get(id) ?? null);
  } catch {
    return null;
  }
}

/** Tab kinds in the document, in tab order, each kind once (the card's kind chip). */
export function localDocKinds(id: string, doc = loadLocalDocument(id)): string[] {
  return doc ? [...new Set(orderedTabs(doc).map((t) => t.kind.type))] : [];
}
