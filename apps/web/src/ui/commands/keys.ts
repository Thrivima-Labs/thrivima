/**
 * Shortcut strings ("Mod+Shift+Z", "Shift+E", "Escape", "Shift+Digit1", "?"):
 * parsing, matching against keyboard events, and display.
 */

export type Platform = "mac" | "other";

/** The parts of a KeyboardEvent that matching needs (tests pass plain objects). */
export interface KeyLike {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

export interface Chord {
  mod: boolean;
  ctrl: boolean;
  meta: boolean;
  alt: boolean;
  shift: boolean;
  /** A `KeyboardEvent.key` value, or null when matching by `code`. */
  key: string | null;
  /** A `KeyboardEvent.code` value such as "Digit1", for keys whose `key` changes with Shift. */
  code: string | null;
}

export function detectPlatform(): Platform {
  if (typeof navigator === "undefined") return "other";
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const p = nav.userAgentData?.platform || nav.platform || nav.userAgent || "";
  return /mac|iphone|ipad|ipod/i.test(p) ? "mac" : "other";
}

const MODIFIERS: Record<string, keyof Omit<Chord, "key" | "code">> = {
  mod: "mod", ctrl: "ctrl", control: "ctrl", meta: "meta", cmd: "meta", command: "meta", alt: "alt", option: "alt", shift: "shift",
};

const KEY_ALIASES: Record<string, string> = {
  esc: "Escape", escape: "Escape", enter: "Enter", return: "Enter", tab: "Tab", space: " ", spacebar: " ",
  del: "Delete", delete: "Delete", backspace: "Backspace", insert: "Insert", home: "Home", end: "End",
  pageup: "PageUp", pagedown: "PageDown", up: "ArrowUp", down: "ArrowDown", left: "ArrowLeft", right: "ArrowRight",
  arrowup: "ArrowUp", arrowdown: "ArrowDown", arrowleft: "ArrowLeft", arrowright: "ArrowRight", plus: "+", minus: "-",
};

const cache = new Map<string, Chord>();

export function parseShortcut(shortcut: string): Chord {
  const hit = cache.get(shortcut);
  if (hit) return hit;
  // "Mod++" binds the plus key itself.
  const parts = shortcut.endsWith("++") ? [...shortcut.slice(0, -2).split("+"), "+"] : shortcut.split("+");
  const chord: Chord = { mod: false, ctrl: false, meta: false, alt: false, shift: false, key: null, code: null };
  const last = parts.pop()?.trim() ?? "";
  for (const p of parts) {
    const m = MODIFIERS[p.trim().toLowerCase()];
    if (!m) throw new Error(`Unknown modifier "${p}" in shortcut "${shortcut}"`);
    chord[m] = true;
  }
  if (!last) throw new Error(`Shortcut "${shortcut}" has no key`);
  if (/^(Digit[0-9]|Key[A-Z]|Numpad\w+)$/.test(last)) chord.code = last;
  else if (/^F([1-9]|1[0-9]|2[0-4])$/i.test(last)) chord.key = last.toUpperCase();
  else chord.key = KEY_ALIASES[last.toLowerCase()] ?? last;
  cache.set(shortcut, chord);
  return chord;
}

const isLetter = (k: string) => /^[a-z]$/i.test(k);

/**
 * Whether a key event triggers `shortcut`. A binding to Delete also answers
 * Backspace (plan 2.6: "Delete / Backspace"): Mac keyboards label Backspace
 * "delete" and have no forward-delete key, and the chip shows ⌫ there.
 */
export function matchesShortcut(shortcut: string, e: KeyLike, platform: Platform): boolean {
  const c = parseShortcut(shortcut);
  const ctrl = c.ctrl || (c.mod && platform !== "mac");
  const meta = c.meta || (c.mod && platform === "mac");
  if (e.ctrlKey !== ctrl || e.metaKey !== meta || e.altKey !== c.alt) return false;
  if (c.code) return e.shiftKey === c.shift && e.code === c.code;
  const key = c.key!;
  if (key.length === 1 && !isLetter(key) && key !== " ") {
    // "?" and "+" already say whether Shift was needed, and that depends on the layout.
    return e.key === key;
  }
  if (e.shiftKey !== c.shift) return false;
  if (key === "Delete" && e.key === "Backspace") return true;
  if (isLetter(key)) {
    if (e.key.toLowerCase() === key.toLowerCase()) return true;
    // Non-Latin layouts (and Option on macOS) report another character for the
    // same physical key; fall back to its position so Mod+Z still undoes.
    return e.key.length === 1 && e.key > "\x7e" && e.code === `Key${key.toUpperCase()}`;
  }
  return e.key.toLowerCase() === key.toLowerCase();
}

// Delete is ⌫ on macOS: its keyboards have no ⌦ key, and Delete bindings answer Backspace too.
const KEY_LABELS: Record<string, [mac: string, other: string]> = {
  Escape: ["Esc", "Esc"], Enter: ["↩", "Enter"], Delete: ["⌫", "Del"], Backspace: ["⌫", "Backspace"], Tab: ["⇥", "Tab"],
  " ": ["Space", "Space"], ArrowUp: ["↑", "↑"], ArrowDown: ["↓", "↓"], ArrowLeft: ["←", "←"], ArrowRight: ["→", "→"],
  // A typographic minus: the ASCII hyphen reads much lighter than "+" in a menu's shortcut column.
  "-": ["\u2212", "\u2212"],
};

const keyLabel = (c: Chord, platform: Platform) => {
  if (c.code) return c.code.replace(/^(Digit|Key|Numpad)/, "");
  const k = c.key!;
  const l = KEY_LABELS[k];
  if (l) return platform === "mac" ? l[0] : l[1];
  return k.length === 1 ? k.toUpperCase() : k;
};

/** "Ctrl+Shift+Z" elsewhere, "⇧⌘Z" on macOS (Apple's modifier order: ⌃⌥⇧⌘). */
export function formatShortcut(shortcut: string, platform: Platform = detectPlatform()): string {
  const c = parseShortcut(shortcut);
  const ctrl = c.ctrl || (c.mod && platform !== "mac");
  const meta = c.meta || (c.mod && platform === "mac");
  const key = keyLabel(c, platform);
  if (platform === "mac") return `${ctrl ? "⌃" : ""}${c.alt ? "⌥" : ""}${c.shift ? "⇧" : ""}${meta ? "⌘" : ""}${key}`;
  return [ctrl && "Ctrl", meta && "Meta", c.alt && "Alt", c.shift && "Shift", key].filter(Boolean).join("+");
}

/** The `aria-keyshortcuts` form, e.g. "Control+Shift+Z" or "Meta+K". */
export function ariaKeyShortcuts(shortcut: string, platform: Platform = detectPlatform()): string {
  const c = parseShortcut(shortcut);
  const ctrl = c.ctrl || (c.mod && platform !== "mac");
  const meta = c.meta || (c.mod && platform === "mac");
  const key = c.code ? c.code.replace(/^(Digit|Key|Numpad)/, "") : c.key === " " ? "Space" : c.key!;
  return [ctrl && "Control", c.alt && "Alt", c.shift && "Shift", meta && "Meta", key.length === 1 ? key.toUpperCase() : key].filter(Boolean).join("+");
}
