import { useEffect, useRef } from "react";

/**
 * Android's Back closes the open phone sheet (the expanded chat, Tools)
 * instead of leaving the document. The router listens to hashchange only
 * (shell/router.ts), so an entry pushed at the same address is invisible to
 * it: Back pops that entry and fires only popstate. One entry serves
 * whichever sheet is open (a sheet that takes over from another reuses it).
 * Closed some other way, the sheet takes its entry back, unless the person
 * has navigated since: then the entry stays, as a harmless step at the same
 * address, rather than undoing their navigation.
 */
export function useBackCloses(open: boolean, close: () => void): void {
  const latest = useRef(close);
  useEffect(() => {
    latest.current = close;
  });
  useEffect(() => {
    if (!open) return;
    const mark = Math.random();
    if ((history.state as { gcSheet?: number } | null)?.gcSheet) history.replaceState({ gcSheet: mark }, "");
    else history.pushState({ gcSheet: mark }, "");
    let popped = false;
    const onPop = () => {
      popped = true;
      latest.current();
    };
    addEventListener("popstate", onPop);
    return () => {
      removeEventListener("popstate", onPop);
      // Later, so a sheet that takes over in the same commit (or a StrictMode re-run) has claimed the entry first.
      if (!popped) setTimeout(() => (history.state as { gcSheet?: number } | null)?.gcSheet === mark && history.back(), 0);
    };
  }, [open]);
}
