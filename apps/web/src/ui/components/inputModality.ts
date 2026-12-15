/**
 * Whether the user last used a keyboard or a pointer. Browsers' :focus-visible
 * heuristics report true when a closing menu hands focus back to its trigger
 * after a mouse click, so tooltips ask this instead before opening on focus.
 */
let last: "keyboard" | "pointer" = "pointer";
let installed = false;

export function lastInputWasKeyboard(): boolean {
  if (!installed && typeof window !== "undefined") {
    installed = true;
    // Capture phase, so nothing that stops propagation can hide an event from it.
    window.addEventListener("keydown", () => (last = "keyboard"), true);
    window.addEventListener("pointerdown", () => (last = "pointer"), true);
    // Before the first event, assume a keyboard if something already has visible focus.
    try {
      if (document.activeElement?.matches(":focus-visible")) last = "keyboard";
    } catch {
      // Selector unsupported: keep the default.
    }
  }
  return last === "keyboard";
}

/** Installs the listeners up front, so the very first focus is classified correctly. */
export function trackInputModality(): void {
  lastInputWasKeyboard();
}
