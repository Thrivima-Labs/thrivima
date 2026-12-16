/**
 * Import requests (STEP, IGES and STL files) travel from wherever the command is
 * (the "+" tab menu, a drop, the Component toolbar, the assembly's Insert,
 * a feature's "Replace file…") to the document's one import host, which owns
 * the lazily loaded dialog. Small and dependency-free: it is in the
 * first-load bundle.
 */

/** Why every import command is off without a server. */
export const IMPORT_LOCAL_REASON = "Importing CAD files needs the Thrivima server (its geometry kernel)";

/** File types the import accepts (input `accept` and drop filtering). */
export const IMPORT_ACCEPT = ".step,.stp,.iges,.igs,.stl";

export function isCadFileName(name: string): boolean {
  return /\.(step|stp|p21|iges|igs|stl)$/i.test(name.trim());
}

/** 2D drawings, imported as sketches. DWG is accepted only so the server can say why it is refused. */
export const DRAWING_ACCEPT = ".dxf,.dwg";

export function isDrawingFileName(name: string): boolean {
  return /\.(dxf|dwg)$/i.test(name.trim());
}

/** Anything one of the import dialogs takes. */
export function isImportFileName(name: string): boolean {
  return isCadFileName(name) || isDrawingFileName(name);
}

export type ImportTarget =
  /** New tabs: an assembly, the parts, or one part (the dialog asks). */
  | { kind: "new" }
  /** An import feature in this Component. */
  | { kind: "studio"; tabId: string }
  /** Components for the parts, instances inserted into this assembly. */
  | { kind: "assembly"; tabId: string }
  /**
   * Upload a new file for an existing import feature (Replace file…). With
   * `onUploaded` (the feature's open dialog) the new file goes into the
   * dialog's draft; without it the feature changes at once.
   */
  | { kind: "replace"; tabId: string; featureId: string; onUploaded?: (hash: string, name: string) => void };

export interface ImportRequest {
  target: ImportTarget;
  /** A file already chosen (a drop, the dashboard); otherwise the dialog asks. */
  file?: File;
}

type Listener = (r: ImportRequest) => void;
const listeners = new Set<Listener>();

/** Ask the open document to import; false when no document can (local mode, no host). */
export function requestImport(r: ImportRequest): boolean {
  if (!listeners.size) return false;
  listeners.forEach((l) => l(r));
  return true;
}

export function onImportRequest(l: Listener): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

/** Is an import host listening (a server-mode document is open)? */
export function canImport(): boolean {
  return listeners.size > 0;
}

// The open server document, for links to its files (Download original).
let current: { docId: string } | null = null;
export function setImportDocument(d: { docId: string } | null) {
  current = d;
}
export function importDocument(): { docId: string } | null {
  return current;
}

// A file chosen on the dashboard waits here while its new document opens.
const pending = new Map<string, File>();

export function stashImportFile(docId: string, file: File) {
  pending.set(docId, file);
}

export function takeImportFile(docId: string): File | undefined {
  const f = pending.get(docId);
  pending.delete(docId);
  return f;
}
