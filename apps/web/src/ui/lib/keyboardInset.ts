/** Apart from the keypad, so that a page that only makes room for the phone's own keyboard does not load that one. */
import { useEffect, useLayoutEffect, useState } from "react";

/**
 * Publishes the larger of `covered` (the keypad) and what the system keyboard
 * covers of the layout viewport, as --ui-kb-h and html[data-kb]. Where the
 * browser resizes the layout for its keyboard (interactive-widget) the
 * keyboard part is 0. A pinch-zoomed page is not a keyboard.
 */
export function useKeyboardInset(covered: number): void {
  const [system, setSystem] = useState(0);
  useEffect(() => {
    const vv = typeof window === "undefined" ? undefined : window.visualViewport;
    if (!vv) return;
    const on = () => {
      const inset = window.innerHeight - vv.height - vv.offsetTop;
      setSystem(vv.scale < 1.05 && inset > 80 ? Math.round(inset) : 0);
    };
    vv.addEventListener("resize", on);
    vv.addEventListener("scroll", on);
    on();
    return () => {
      vv.removeEventListener("resize", on);
      vv.removeEventListener("scroll", on);
    };
  }, []);
  const h = Math.max(covered, system);
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (h > 0) {
      root.style.setProperty("--ui-kb-h", `${h}px`);
      root.setAttribute("data-kb", "");
    } else {
      root.style.removeProperty("--ui-kb-h");
      root.removeAttribute("data-kb");
    }
    return () => {
      root.style.removeProperty("--ui-kb-h");
      root.removeAttribute("data-kb");
    };
  }, [h]);
}
