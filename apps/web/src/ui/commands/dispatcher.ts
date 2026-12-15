import { detectPlatform, type KeyLike, type Platform } from "./keys";
import { isEnabled, registry, type CommandRegistry } from "./registry";
import { setSharedTypingRun, TypingRun } from "./typingRun";

export interface KeyEventLike extends KeyLike {
  target: EventTarget | null;
  defaultPrevented: boolean;
  isComposing?: boolean;
  preventDefault(): void;
  stopPropagation(): void;
}

const EDITABLE = "input, textarea, select, .cm-editor";

/** Text fields, selects and the code editor own their keys unless a command opts in with `allowInInput`. */
export function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as (EventTarget & { closest?: (selector: string) => unknown; isContentEditable?: boolean }) | null;
  if (!el || typeof el.closest !== "function") return false;
  return el.isContentEditable === true || el.closest(EDITABLE) != null;
}

/**
 * Handles one keydown. Returns true when a command ran. Only handled keys are
 * stopped and prevented; everything else keeps propagating, so a sketch no
 * longer swallows Ctrl+K (AX-13).
 */
export function handleKeyDown(e: KeyEventLike, reg: CommandRegistry = registry, platform: Platform = detectPlatform()): boolean {
  // A component that already handled the key (CodeMirror, a menu) prevents it.
  if (e.defaultPrevented || e.isComposing) return false;
  const cmd = reg.match(e, platform, isEditableTarget(e.target));
  // A disabled innermost binding still owns the key, so outer scopes do not see it.
  if (!cmd || !isEnabled(cmd)) return false;
  e.preventDefault();
  e.stopPropagation();
  cmd.run();
  return true;
}

/**
 * The app's single keydown listener. It listens in the bubble phase on window,
 * after components, so their own key handling and preventDefault come first.
 */
export function installKeyboardDispatcher(
  target: Pick<Window, "addEventListener" | "removeEventListener"> = window,
  reg: CommandRegistry = registry,
  /** Told what a typing run outside any field was (typingRun.ts); without it runs are only swallowed. */
  onSwallowed: (text: string) => void = () => undefined,
): () => void {
  const platform = detectPlatform();
  const typing = new TypingRun({ now: () => performance.now(), schedule: (fn, ms) => setTimeout(fn, ms), cancel: (t) => clearTimeout(t as ReturnType<typeof setTimeout>) }, onSwallowed);
  setSharedTypingRun(typing);
  const onKeyDown = (e: KeyboardEvent) => {
    if (!e.defaultPrevented && !e.isComposing && !isEditableTarget(e.target)) {
      const cmd = reg.match(e, platform, false);
      const runnable = cmd && isEnabled(cmd) ? cmd : null;
      if (typing.key(e, runnable ? () => runnable.run() : null) === "stop") {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
    }
    handleKeyDown(e, reg, platform);
  };
  // A click right after a digit sees its shortcut done (the filter it chose picks this click).
  const onPointerDown = () => typing.flush();
  target.addEventListener("keydown", onKeyDown);
  target.addEventListener("pointerdown", onPointerDown, true);
  return () => {
    target.removeEventListener("keydown", onKeyDown);
    target.removeEventListener("pointerdown", onPointerDown, true);
    setSharedTypingRun(null);
  };
}
