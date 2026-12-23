import { useEffect, useRef } from "react";

/**
 * Android's Back closes the open phone sheet (the expanded chat, Tools, a menu,
 * a dialog) instead of leaving the page. The router listens to hashchange only
 * (shell/router.ts), so an entry pushed at the same address is invisible to
 * it: Back pops that entry and fires only popstate.
 *
 * What is open stands on a stack with one history entry each (`gcSheet` is how
 * deep), so Back closes the top one, and a question asked over Settings leaves
 * Settings open. The entries are put right a moment after something opens or
 * closes, not at once: a sheet that takes over from another in the same breath
 * then reuses its entry. Something closed another way gives its entry back,
 * unless the person has navigated since: then Back passes over the entry.
 */
interface Open {
  close: () => void;
  /** Back was pressed on it. One that stays open all the same (it is still saving) does not hold the person: the next Back leaves. */
  spent?: boolean;
}

const stack: Open[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;
/** Longer than React takes to close one sheet after opening the next. */
const SETTLE_MS = 40;

const depth = (): number => {
  const v = (history.state as { gcSheet?: unknown } | null)?.gcSheet;
  return typeof v === "number" && v > 0 ? v : 0;
};
/** The entry the page is on, as last seen: not 0 after a reload with something open. */
let at = typeof window === "undefined" ? 0 : depth();

const top = (): Open | undefined => stack.filter((o) => !o.spent).at(-1);

function settle(): void {
  timer = undefined;
  const want = stack.filter((o) => !o.spent).length;
  at = depth();
  if (want > at) {
    while (at < want) history.pushState({ gcSheet: ++at }, "");
  } else if (want < at) {
    const n = at - want;
    // Before the pop arrives, so it closes nothing.
    at = want;
    history.go(-n);
  }
}

const settleSoon = () => {
  clearTimeout(timer);
  timer = setTimeout(settle, SETTLE_MS);
};

function onPop(): void {
  const now = depth();
  const gone = at - now;
  at = now;
  // Back onto the entry of a sheet whose page was left from it: nothing is open there, so it goes on to the page itself.
  if (now > 0 && !stack.length) return settleSoon();
  for (let i = 0; i < gone; i++) {
    const o = top();
    if (!o) return;
    o.spent = true;
    o.close();
  }
}

if (typeof window !== "undefined") addEventListener("popstate", onPop);

function push(o: Open): () => void {
  stack.push(o);
  settleSoon();
  return () => {
    stack.splice(stack.indexOf(o), 1);
    settleSoon();
  };
}

/** While `open`, the phone's Back calls `close`, once. */
export function useBackCloses(open: boolean, close: () => void): void {
  const latest = useRef(close);
  useEffect(() => {
    latest.current = close;
  });
  useEffect(() => (open ? push({ close: () => latest.current() }) : undefined), [open]);
}

/** For tests: the same without React. */
export const openForBack = push;
