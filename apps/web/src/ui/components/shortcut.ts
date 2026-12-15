/**
 * Display forms of a shortcut string ("Mod+Shift+Z", "Shift+E", "F", "Shift+Digit1").
 * Parsing lives in the command layer (ui/commands/keys.ts) so menus, tooltips
 * and the dispatcher can never disagree about what a binding means.
 */
import { ariaKeyShortcuts, detectPlatform, formatShortcut as formatKeys, parseShortcut, type Platform } from "../commands/keys";

export type { Platform };

/** "Ctrl+Shift+Z" elsewhere, "⇧⌘Z" on macOS. */
export function formatShortcut(shortcut: string, platform: Platform = detectPlatform()): string {
  return formatKeys(shortcut, platform);
}

/** The `aria-keyshortcuts` value: "Control+Shift+Z", "Meta+K", "Shift+1". */
export function ariaKeyshortcuts(shortcut: string, platform: Platform = detectPlatform()): string {
  return ariaKeyShortcuts(shortcut, platform);
}

// check-ui-allow glyph-icon: macOS modifier symbols label keys
const MAC_MODIFIERS = new Set(["⌃", "⌥", "⇧", "⌘"]);

/**
 * One label per key, in the order they are pressed, for rendering chips:
 * ["Ctrl", "Shift", "Z"] elsewhere, ["⇧", "⌘", "Z"] on macOS.
 */
export function shortcutKeys(shortcut: string, platform: Platform = detectPlatform()): string[] {
  const text = formatKeys(shortcut, platform);
  if (platform === "mac") {
    const keys: string[] = [];
    let i = 0;
    for (const ch of text) {
      if (!MAC_MODIFIERS.has(ch)) break;
      keys.push(ch);
      i += ch.length;
    }
    const rest = text.slice(i);
    if (rest) keys.push(rest);
    return keys;
  }
  // "Ctrl++" is Ctrl and the plus key.
  if (text.endsWith("++")) return [...text.slice(0, -2).split("+"), "+"];
  return text.split("+");
}

const SPOKEN_KEYS: Record<string, string> = {
  "↑": "Up Arrow", "↓": "Down Arrow", "←": "Left Arrow", "→": "Right Arrow",
  Esc: "Escape", Del: "Delete", "+": "Plus", "-": "Minus", "\u2212": "Minus", "?": "Question mark",
};

/**
 * A screen-reader friendly form for tooltip descriptions: "Control+Shift+Z",
 * "Shift+Command+Z" on macOS. Visible text uses `formatShortcut`.
 */
export function spokenShortcut(shortcut: string, platform: Platform = detectPlatform()): string {
  const c = parseShortcut(shortcut);
  const mac = platform === "mac";
  const ctrl = c.ctrl || (c.mod && !mac);
  const meta = c.meta || (c.mod && mac);
  const key = shortcutKeys(shortcut, "other").at(-1) ?? "";
  const words = [ctrl && "Control", c.alt && (mac ? "Option" : "Alt"), c.shift && "Shift", meta && (mac ? "Command" : "Meta"), SPOKEN_KEYS[key] ?? key];
  return words.filter(Boolean).join("+");
}
