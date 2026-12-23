/**
 * Collaboration changes made outside a panel (a command run by an agent or
 * from a context menu, addendum UX-D) tell the panels that show them to
 * reload, and the "current" item of each kind (the review open in Reviews,
 * the thread last focused in Comments) is what a command without an id acts on.
 */
import { useEffect } from "react";

/** "notifications": they were all marked read. "notifications-read": the list was looked at, so none is new any more, but it still shows which were. */
export type Topic = "comments" | "reviews" | "releases" | "versions" | "branches" | "history" | "share" | "notifications" | "notifications-read" | "teams";

const subs = new Map<Topic, Set<() => void>>();

/** Something of `topic` changed: the panels that list it reload. */
export function changed(topic: Topic): void {
  for (const fn of [...(subs.get(topic) ?? [])]) fn();
}

/** Calls `fn` whenever `topic` changes while mounted. */
export function useOnChanged(topic: Topic, fn: () => void): void {
  useEffect(() => {
    let set = subs.get(topic);
    if (!set) subs.set(topic, (set = new Set()));
    const mine = set;
    mine.add(fn);
    return () => {
      mine.delete(fn);
    };
  }, [topic, fn]);
}

export type CurrentKind = "comment" | "review" | "release" | "version" | "branch" | "change";
const current = new Map<CurrentKind, string>();

/** The item of `kind` the user last worked with (focused, opened or right-clicked). */
export function setCurrent(kind: CurrentKind, id: string | null): void {
  if (id) current.set(kind, id);
  else current.delete(kind);
}

export function getCurrent(kind: CurrentKind): string | undefined {
  return current.get(kind);
}

/** Clears every remembered selection (called when switching documents). */
export function clearCurrent(): void {
  current.clear();
}
