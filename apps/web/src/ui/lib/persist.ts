/**
 * Per-viewer UI memory (dock widths, collapsed sections, a split button's last
 * tool, a floating dialog's position). Web Storage can be missing or throw in
 * private windows and with blocked site data, so every read falls back to the
 * default and every write is best effort: this state is a convenience, never
 * something the app depends on.
 */
import { type SetStateAction, useCallback, useEffect, useRef, useState } from "react";

const PREFIX = "graphicad.ui.";

/** Without `valid`, a stored value is accepted when it has the fallback's type (anything, for a null fallback). */
export function readPersisted<T>(key: string, fallback: T, valid?: (v: unknown) => v is T): T {
  try {
    const raw = window.localStorage.getItem(PREFIX + key);
    if (raw == null) return fallback;
    const v: unknown = JSON.parse(raw);
    const ok = valid ? valid(v) : fallback == null || (v != null && typeof v === typeof fallback && Array.isArray(v) === Array.isArray(fallback));
    if (ok) return v as T;
  } catch {
    /* unavailable or corrupt: use the default */
  }
  return fallback;
}

export function writePersisted(key: string, value: unknown): void {
  try {
    if (value === undefined) window.localStorage.removeItem(PREFIX + key);
    else window.localStorage.setItem(PREFIX + key, JSON.stringify(value));
  } catch {
    /* quota or blocked storage: the value simply is not remembered */
  }
}

/**
 * `useState` that remembers its value under `key` (nothing is stored while the
 * key is null). Only values set through the returned setter are written, so a
 * default never overwrites what another session stored. Two components sharing
 * a key do not sync live; give each piece of state its own key.
 */
export function usePersistentState<T>(
  key: string | null | undefined,
  initial: T,
  valid?: (v: unknown) => v is T,
): [T, (next: SetStateAction<T>) => void] {
  const [value, setValue] = useState<T>(() => (key ? readPersisted(key, initial, valid) : initial));
  const keyRef = useRef(key);
  const dirty = useRef(false);
  // A new key means a different thing is being remembered: load its value.
  useEffect(() => {
    if (keyRef.current === key) return;
    keyRef.current = key;
    dirty.current = false;
    setValue(key ? readPersisted(key, initial, valid) : initial);
    // `initial` and `valid` only matter when the key changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(() => {
    if (!dirty.current) return;
    dirty.current = false;
    if (keyRef.current) writePersisted(keyRef.current, value);
  }, [value]);
  const set = useCallback((next: SetStateAction<T>) => {
    dirty.current = true;
    setValue(next);
  }, []);
  return [value, set];
}
