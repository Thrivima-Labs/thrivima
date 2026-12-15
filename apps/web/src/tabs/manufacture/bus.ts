/**
 * Requests to open the manufacturing hand-off (cut list, nesting, frames,
 * 3D-print check, assembly instructions) travel from the command palette or a
 * menu to the document's host, which owns the lazily loaded dialog. Small and
 * dependency-free: it is in the first-load bundle.
 */
export type ManufactureSection = "cutlist" | "nest" | "frames" | "print" | "instructions" | "cost";

type Listener = (section?: ManufactureSection) => void;
const listeners = new Set<Listener>();

/** Ask the open document's host; false when no document is open. */
export function requestManufacture(section?: ManufactureSection): boolean {
  if (!listeners.size) return false;
  listeners.forEach((l) => l(section));
  return true;
}

export function onManufactureRequest(l: Listener): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}
