import { ariaKeyshortcuts, formatShortcut, shortcutKeys, spokenShortcut, type Platform } from "./shortcut";
import "./Kbd.css";

export { ariaKeyshortcuts, formatShortcut, shortcutKeys, spokenShortcut };

export interface KbdProps {
  /** A command-layer shortcut string: "Mod+K", "Shift+E", "F", "Shift+Digit1". */
  shortcut: string;
  className?: string;
  /** Forces a platform; the gallery uses it to show both. Defaults to the running one. */
  platform?: Platform;
  /** "chips" (default) draws one key per chip; "text" is one quiet string, as in native menus ("Ctrl+Shift+Z", "⇧⌘Z"). */
  variant?: "chips" | "text";
}

/**
 * A shortcut as key chips (⌘ K on macOS, Ctrl K elsewhere). Screen readers get
 * one spoken string instead of a run of separate symbols.
 */
export function Kbd({ shortcut, className, platform, variant = "chips" }: KbdProps) {
  const cls = ["ui-kbd", variant === "text" && "ui-kbd--text", className].filter(Boolean).join(" ");
  return (
    <kbd className={cls}>
      <span className="ui-sr-only">{spokenShortcut(shortcut, platform)}</span>
      {variant === "text" ? (
        <span className="ui-kbd-text" aria-hidden="true">{formatShortcut(shortcut, platform)}</span>
      ) : (
        <span className="ui-kbd-keys" aria-hidden="true">
          {shortcutKeys(shortcut, platform).map((k, i) => (
            <kbd key={i} className="ui-kbd-key">{k}</kbd>
          ))}
        </span>
      )}
    </kbd>
  );
}
