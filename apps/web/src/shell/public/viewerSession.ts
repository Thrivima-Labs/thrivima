/**
 * A published document as its viewers hold it: the main branch's head,
 * read-only (role "viewer", every edit refused). The tabs' own read-only
 * modes follow from the role, as for a viewer on a shared document.
 */
import type { DocSession } from "../../doc/session";
import type { Collaborator, Document, HistoryEntry } from "../../doc/types";

export class ViewerSession implements DocSession {
  readonly kind = "local" as const;
  constructor(private readonly current: Document) {}
  doc() { return this.current; }
  role() { return "viewer" as const; }
  apply() { return false; }
  undo() {}
  redo() {}
  canUndo() { return false; }
  canRedo() { return false; }
  history(): HistoryEntry[] { return []; }
  collaborators(): Collaborator[] { return []; }
  setPresence() {}
  subscribe() { return () => {}; }
  status() { return "live" as const; }
  saving() { return false; }
  close() {}
}
