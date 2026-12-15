/**
 * Requests for the standard parts library travel from wherever the command
 * is (the assembly's Insert, a hole's right-click menu, the Component
 * toolbar, the "+" tab menu, the palette) to the document's library host,
 * which owns the lazily loaded browser. Small and dependency-free: it is in
 * the first-load bundle.
 */
import type { Document } from "../doc/types";
import type { AssemblyInsertContext } from "../tabs/assembly/insertSources";

/** Why the library's server-only targets are off in local mode. */
export const LIBRARY_LOCAL_REASON = "Library parts are exact solids built by the Thrivima server; here you can preview them and add one as an OpenSCAD tab.";

export type LibraryTarget =
  /** Instances in this assembly. */
  | { kind: "assembly"; tabId: string; ctx: AssemblyInsertContext }
  /** Features in this Component. */
  | { kind: "studio"; tabId: string }
  /** The browser picks: the open tab, else a new library Component (an OpenSCAD tab in local mode). */
  | { kind: "auto" };

export interface LibraryRequest {
  target: LibraryTarget;
  /** Open on this family (an id such as "iso4762"). */
  family?: string;
  /** Smart fasteners: open on the holes of this instance, starting with the one under `ref`. */
  fastener?: { instance?: string; ref?: string };
  /** A belt round these two pulley instances. */
  belt?: { pulleys: [string, string] };
}

type Listener = (r: LibraryRequest) => void;
const listeners = new Set<Listener>();

/** Ask the open document's library host; false when no document is open. */
export function requestLibrary(r: LibraryRequest): boolean {
  if (!listeners.size) return false;
  listeners.forEach((l) => l(r));
  return true;
}

export function onLibraryRequest(l: Listener): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

// The assembly on screen, so commands from the palette can insert into it.
let assembly: AssemblyInsertContext | null = null;
const assemblyListeners = new Set<(ctx: AssemblyInsertContext | null) => void>();
export function setLibraryAssembly(ctx: AssemblyInsertContext | null) {
  assembly = ctx;
  assemblyListeners.forEach((l) => l(ctx));
}
/** Follows the assembly on screen, so commands that need one turn on and off with it (R5F-23). */
export function onLibraryAssembly(l: (ctx: AssemblyInsertContext | null) => void): () => void {
  assemblyListeners.add(l);
  return () => {
    assemblyListeners.delete(l);
  };
}
export function libraryAssembly(): AssemblyInsertContext | null {
  return assembly;
}

// The open document and whether a server builds its parts, for sources that read library tabs (a belt's pulleys).
let host: { doc: () => Document; server: boolean } | null = null;
export function setLibraryHost(h: { doc: () => Document; server: boolean } | null) {
  host = h;
}
export function libraryHost(): { doc: () => Document; server: boolean } | null {
  return host;
}

/** Why belts cannot go in here, in local mode. */
export const BELT_LOCAL_REASON = "Belts are exact solids built by the Thrivima server";

/** Why parts from other documents cannot be inserted in local mode. */
export const LINKED_LOCAL_REASON = "Parts from other documents need the Thrivima server: each document lives there";

// "Insert from another document…": the assembly asks, the document's library host shows the dialog.
type LinkedListener = (ctx: AssemblyInsertContext) => void;
const linkedListeners = new Set<LinkedListener>();
export function requestLinked(ctx: AssemblyInsertContext): boolean {
  if (!linkedListeners.size) return false;
  linkedListeners.forEach((l) => l(ctx));
  return true;
}
export function onLinkedRequest(l: LinkedListener): () => void {
  linkedListeners.add(l);
  return () => {
    linkedListeners.delete(l);
  };
}
