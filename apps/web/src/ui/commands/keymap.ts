/**
 * The user's own key bindings (Preferences, Keyboard shortcuts), kept in this
 * browser under `graphicad.pref.keymap` as `{ "<command id>": ["Mod+Shift+E"] }`.
 * Only changed commands are stored, so a default that ships later still
 * reaches everyone who never touched that command; an empty list means the
 * user removed the command's keys. The list replaces the command's shortcut
 * and its hidden extra keys alike: the first entry is the one shown.
 *
 * The registry applies the map to every command it hands out, so menus, the
 * palette, the shortcut sheet and the key dispatcher agree. Places that show
 * a command's key from their own command objects use `effectiveShortcut`.
 */
import { parseShortcut } from "./keys";
import type { Command } from "./types";

export type Keymap = Readonly<Record<string, readonly string[]>>;

// The prefs.ts scheme (`graphicad.pref.<name>`), spelled out here so the command layer does not import the shell.
const STORAGE_KEY = "graphicad.pref.keymap";
const EMPTY: Keymap = Object.freeze({});

let current: Keymap | null = null;
const listeners = new Set<() => void>();
let watchingStorage = false;

const parses = (s: unknown): s is string => {
  if (typeof s !== "string" || !s) return false;
  try {
    parseShortcut(s);
    return true;
  } catch {
    return false;
  }
};

/** Drops what a hand-edited or older entry could hold that the dispatcher cannot use. */
export function cleanKeymap(raw: unknown): Keymap {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return EMPTY;
  const out: Record<string, readonly string[]> = {};
  for (const [id, keys] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(keys)) continue;
    out[id] = [...new Set(keys.filter(parses))];
  }
  return Object.freeze(out);
}

function load(): Keymap {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? cleanKeymap(JSON.parse(raw)) : EMPTY;
  } catch {
    return EMPTY;
  }
}

/** The current overrides; the same object until they change, so it works as a store snapshot. */
export function getKeymap(): Keymap {
  return (current ??= load());
}

function emit() {
  for (const l of [...listeners]) l();
}

export function setKeymap(next: Keymap): void {
  current = cleanKeymap(next);
  try {
    if (Object.keys(current).length) localStorage.setItem(STORAGE_KEY, JSON.stringify(current));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Blocked storage: the keys last for this visit only.
  }
  emit();
}

/** Sets `id`'s keys (an empty list removes them), or with null goes back to its default. */
export function setBindings(id: string, keys: readonly string[] | null): void {
  const next: Record<string, readonly string[]> = { ...getKeymap() };
  if (keys === null) delete next[id];
  else next[id] = keys;
  setKeymap(next);
}

export function resetKeymap(): void {
  setKeymap(EMPTY);
}

export function subscribeKeymap(fn: () => void): () => void {
  listeners.add(fn);
  // Another tab of the app changed the keys: follow it.
  if (!watchingStorage && typeof window !== "undefined") {
    watchingStorage = true;
    window.addEventListener("storage", (e) => {
      if (e.key !== STORAGE_KEY && e.key !== null) return;
      current = null;
      emit();
    });
  }
  return () => void listeners.delete(fn);
}

/** The user's keys for `id`, or undefined when they never changed them. */
export function overrideOf(id: string, km: Keymap = getKeymap()): readonly string[] | undefined {
  return Object.prototype.hasOwnProperty.call(km, id) ? km[id] : undefined;
}

/** The key to show for `id`: the user's first key, none when they removed it, else `fallback` (the built-in one). */
export function effectiveShortcut(id: string, fallback?: string, km: Keymap = getKeymap()): string | undefined {
  const o = overrideOf(id, km);
  return o ? o[0] : fallback;
}

/** Every key that triggers `c`, shown one first. */
export const bindingsOf = (c: Pick<Command, "shortcut" | "keys">): string[] => (c.shortcut ? [c.shortcut, ...(c.keys ?? [])] : [...(c.keys ?? [])]);

const applied = new WeakMap<Command, { km: Keymap; out: Command }>();

/**
 * `c` with the user's keys, or `c` itself when they did not change it. The
 * copy keeps the built-in keys in `defaults` for Reset, and is cached per
 * command object so menus that compare by identity stay calm.
 */
export function withKeymap(c: Command, km: Keymap = getKeymap()): Command {
  const o = overrideOf(c.id, km);
  if (!o) return c;
  const hit = applied.get(c);
  if (hit && hit.km === km) return hit.out;
  const out: Command = { ...c, shortcut: o[0], keys: o.length > 1 ? o.slice(1) : undefined, defaults: { shortcut: c.shortcut, keys: c.keys } };
  applied.set(c, { km, out });
  return out;
}
