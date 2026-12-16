/**
 * Active document title hook: lets panels mounted inside a tab (such as the AI
 * Assistant) read the current document's name and rename it without prop-drilling
 * through every studio. Scoped by `docId` so a background run never renames a
 * different document.
 */

export interface ActiveDocTitle {
  docId: string;
  getName: () => string;
  rename: (name: string) => void;
}

let active: ActiveDocTitle | null = null;

export function registerActiveDocTitle(entry: ActiveDocTitle): () => void {
  active = entry;
  return () => {
    if (active === entry) active = null;
  };
}

export function getActiveDocTitle(docId?: string): ActiveDocTitle | null {
  if (!active) return null;
  if (docId && active.docId !== docId) return null;
  return active;
}
