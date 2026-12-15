/**
 * Which key bindings collide (Preferences, Keyboard shortcuts). Pure: the
 * editor hands in what is registered now plus push to talk.
 *
 * Two bindings collide when the same key press would trigger both: their
 * chords match once `Mod` is read as Ctrl or ⌘ for the platform, and both can
 * be live at once. Sketching and a feature's dialog are modes: their commands
 * shadow the tab's on purpose while the mode is open (plan D-19), so an
 * overlap between a mode and the rest is a note, not a conflict. Overlaps
 * within one scope, or among app, document and tab commands, are conflicts.
 */
import { formatShortcut, parseShortcut, type KeyLike, type Platform } from "./keys";
import type { Scope } from "./types";

/** A command's scope, or "talk": push to talk, live wherever the Talk button is (Part Studio, Assembly). */
export type BindingScope = Scope | "talk";

export interface BindingOwner {
  id: string;
  label: string;
  scope: BindingScope;
  /** Every key that triggers it, the shown one first. */
  bindings: readonly string[];
}

export type OverlapKind = "conflict" | "shadow";

export interface ConflictOptions {
  platform: Platform;
  /** Whether a Talk surface is open now: push to talk then also collides with the tab's and modes' keys. */
  talkHere?: boolean;
}

/**
 * What a chord is on `platform`, as the key matcher sees it: "c+keyz" for
 * Mod+Z on Windows, "m+keyz" on macOS. A Delete binding also answers
 * Backspace (keys.ts), so it has two.
 */
export function chordIds(shortcut: string, platform: Platform): string[] {
  const c = parseShortcut(shortcut);
  const ctrl = c.ctrl || (c.mod && platform !== "mac");
  const meta = c.meta || (c.mod && platform === "mac");
  let shift = c.shift;
  let keys: string[];
  if (c.code) keys = [c.code];
  else {
    const k = c.key!;
    if (/^[a-z]$/i.test(k)) keys = [`Key${k.toUpperCase()}`];
    else if (/^[0-9]$/.test(k)) {
      keys = [`Digit${k}`];
      shift = false;
    } else if (k === " ") keys = ["Space"];
    else if (k.length === 1) {
      // "?" and "+" match whatever Shift says (the layout decides), so Shift is not part of them.
      keys = [k];
      shift = false;
    } else if (k === "Delete") keys = ["Delete", "Backspace"];
    else keys = [k];
  }
  const mods = `${ctrl ? "c" : ""}${meta ? "m" : ""}${c.alt ? "a" : ""}${shift ? "s" : ""}`;
  return keys.map((k) => `${mods}+${k.toLowerCase()}`);
}

const safeIds = (s: string, platform: Platform): string[] => {
  try {
    return chordIds(s, platform);
  } catch {
    return [];
  }
};

/** Whether one key press would trigger both `a` and `b`. */
export function sameChord(a: string, b: string, platform: Platform): boolean {
  const ids = safeIds(a, platform);
  return safeIds(b, platform).some((x) => ids.includes(x));
}

const isMode = (s: BindingScope) => s === "sketch" || s === "dialog";

/** How bindings of scopes `a` and `b` on the same chord relate, or null when they are never live together. */
export function overlapKind(a: BindingScope, b: BindingScope, talkHere = false): OverlapKind | null {
  if (a === "talk" || b === "talk") {
    const other = a === "talk" ? b : a;
    // App and document keys work on the Talk surfaces too; a tab's or a mode's only while one is open.
    return other === "talk" || other === "app" || other === "document" || talkHere ? "conflict" : null;
  }
  if (a === b) return "conflict";
  return isMode(a) || isMode(b) ? "shadow" : "conflict";
}

export interface Clash {
  owner: BindingOwner;
  /** The owner's binding that shares the chord. */
  binding: string;
  kind: OverlapKind;
}

/** What giving `shortcut` to `id` (registered in `scope`) would collide with, conflicts first. */
export function clashesFor(id: string, scope: BindingScope, shortcut: string, owners: readonly BindingOwner[], o: ConflictOptions): Clash[] {
  const out: Clash[] = [];
  for (const owner of owners) {
    if (owner.id === id) continue;
    const kind = overlapKind(scope, owner.scope, o.talkHere);
    if (!kind) continue;
    const binding = owner.bindings.find((b) => sameChord(b, shortcut, o.platform));
    if (binding) out.push({ owner, binding, kind });
  }
  return out.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "conflict" ? -1 : 1));
}

export interface Collision {
  a: BindingOwner;
  b: BindingOwner;
  /** `a`'s binding; `b`'s is the same key press. */
  binding: string;
  kind: OverlapKind;
}

/** Every pair of owners that share a key press now, each pair once. */
export function findCollisions(owners: readonly BindingOwner[], o: ConflictOptions): Collision[] {
  const out: Collision[] = [];
  owners.forEach((a, i) => {
    for (const b of owners.slice(i + 1)) {
      if (a.id === b.id) continue;
      const kind = overlapKind(a.scope, b.scope, o.talkHere);
      if (!kind) continue;
      const binding = a.bindings.find((x) => b.bindings.some((y) => sameChord(x, y, o.platform)));
      if (binding) out.push({ a, b, binding, kind });
    }
  });
  return out;
}

/** `bindings` without the ones that answer the same key press as `shortcut`. */
export function withoutChord(bindings: readonly string[], shortcut: string, platform: Platform): string[] {
  return bindings.filter((b) => !sameChord(b, shortcut, platform));
}

// Keys the browser or the operating system acts on before the page sees them (or instead of it).
const BROWSER_KEYS: [shortcut: string, does: string][] = [
  ["Mod+W", "closes the browser tab"],
  ["Mod+Shift+W", "closes the browser window"],
  ["Mod+T", "opens a new browser tab"],
  ["Mod+Shift+T", "reopens a closed browser tab"],
  ["Mod+N", "opens a new browser window"],
  ["Mod+Shift+N", "opens a private browser window"],
  ["Mod+Q", "quits the browser"],
  ["Mod+Tab", "switches tabs or apps"],
  ["Mod+Shift+Tab", "switches tabs or apps"],
  ["Ctrl+Tab", "switches browser tabs"],
  ["Ctrl+Shift+Tab", "switches browser tabs"],
];

// Keys every part of the app answers in its own components, not through commands (ShortcutSheet's "Everywhere").
const APP_KEYS: [shortcut: string, does: string][] = [
  ["Escape", "backs out one level everywhere"],
  ["Tab", "moves between controls"],
  ["Shift+Tab", "moves between controls"],
  ["Shift+F10", "opens the context menu"],
];

const NOT_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "AltGraph", "OS", "Super", "Hyper", "Fn", "FnLock", "CapsLock", "NumLock", "ScrollLock", "Dead", "Unidentified", "Process", "Compose"]);

/** Why `shortcut` cannot be given to a command, or null when it can. */
export function reservedReason(shortcut: string, platform: Platform): string | null {
  let key: string | null;
  try {
    key = parseShortcut(shortcut).key;
  } catch {
    return "That is not a key the app can listen for.";
  }
  if (key && NOT_KEYS.has(key)) return "A shortcut needs a key besides Shift, Ctrl, Alt or Cmd.";
  for (const [s, does] of BROWSER_KEYS)
    if (sameChord(s, shortcut, platform)) return `${formatShortcut(s, platform)} ${does}, so the browser keeps it.`;
  for (const [s, does] of APP_KEYS)
    if (sameChord(s, shortcut, platform)) return `${formatShortcut(s, platform)} ${does}.`;
  return null;
}

/**
 * The shortcut string for a key press, or null for a modifier on its own
 * (the recorder keeps waiting). It matches the press back with
 * `matchesShortcut` on the same platform.
 */
export function shortcutFromEvent(e: KeyLike, platform: Platform): string | null {
  if (NOT_KEYS.has(e.key)) return null;
  const mac = platform === "mac";
  const mods: string[] = [];
  if (mac ? e.metaKey : e.ctrlKey) mods.push("Mod");
  if (mac && e.ctrlKey) mods.push("Ctrl");
  if (!mac && e.metaKey) mods.push("Meta");
  if (e.altKey) mods.push("Alt");
  const code = e.code ?? "";
  let shift = e.shiftKey;
  let key: string;
  if (/^[a-z]$/i.test(e.key)) key = e.key.toUpperCase();
  // Option on macOS and non-Latin layouts type another character; the matcher falls back to the key's place.
  else if (/^Key[A-Z]$/.test(code)) key = code.slice(3);
  // Shift+1 is "!" on one layout and "+" on another: bind the key itself.
  else if (/^Digit[0-9]$/.test(code)) key = code;
  else if (e.key === " " || code === "Space") key = "Space";
  else if (e.key === "+") {
    key = "Plus";
    shift = false;
  } else if (e.key.length === 1) {
    // The character already says whether Shift was down.
    key = e.key;
    shift = false;
  } else key = e.key;
  if (shift) mods.push("Shift");
  return [...mods, key].join("+");
}
