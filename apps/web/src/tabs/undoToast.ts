import { useCallback, useEffect, useRef } from "react";
import { dismissToast, toast } from "../ui";

/**
 * Undo toasts that belong to a tab (plan section 2.6, rule 4): a delete happens
 * at once and the toast offers Undo for 10 s. They go when the tab closes, so
 * an Undo never changes a tab the user has left; Ctrl+Z still undoes there.
 */
export function useUndoToast() {
  const ids = useRef<number[]>([]);
  useEffect(() => () => ids.current.forEach(dismissToast), []);
  return useCallback((title: string, undo: () => void, description?: string) => {
    ids.current.push(toast({ title, description, duration: 10000, action: { label: "Undo", run: undo } }));
  }, []);
}
