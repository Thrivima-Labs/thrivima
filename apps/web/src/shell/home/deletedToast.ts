/**
 * "Deleted", with Undo. Its message outlives the page it was said on, so the same design can be put back or deleted for
 * good under Deleted designs while it still stands there: Undo would then do nothing, and the message goes.
 */
import { dismissToast, toast, type ToastOptions } from "../../ui";

const shown = new Map<string, number>();

export function sayDeleted(docId: string, message: ToastOptions): void {
  shown.set(docId, toast(message));
}

/** This design came back, or is gone for good. */
export function undoIsOver(docId: string): void {
  const id = shown.get(docId);
  if (id !== undefined) dismissToast(id);
  shown.delete(docId);
}
