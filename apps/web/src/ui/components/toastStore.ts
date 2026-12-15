/**
 * Toast queue (plan section 2.5): 4 s, 8 s for errors, 10 s with an action
 * (Undo); at most 3 on screen, the oldest leaving first. The region pauses
 * every timer while it is hovered or focused, so an action stays within
 * reach for as long as the user is on it. Pure, so vitest covers it;
 * Toast.tsx renders it.
 */

export type ToastTone = "neutral" | "success" | "warning" | "danger";

export interface ToastAction {
  label: string;
  run: () => void;
}

export interface ToastOptions {
  title: string;
  description?: string;
  tone?: ToastTone;
  /** "Undo" and the like. A toast with an action stays 10 s (paused while hovered or focused) unless `duration` says otherwise. */
  action?: ToastAction;
  /** Milliseconds; Infinity keeps it until dismissed. */
  duration?: number;
}

export interface ToastRecord {
  id: number;
  title: string;
  description?: string;
  tone: ToastTone;
  action?: ToastAction;
  duration: number;
  /** False while it animates out; the record is dropped shortly after. */
  open: boolean;
}

export const MAX_VISIBLE_TOASTS = 3;
export const TOAST_DURATION = 4000;
export const TOAST_ERROR_DURATION = 8000;
/**
 * A toast with an action (Undo): long enough to read and reach, short enough
 * that toasts never pile up over the canvas. Ctrl+Z stays the way back after
 * it goes.
 */
export const TOAST_ACTION_DURATION = 10000;
/** Long enough for the exit animation (--dur-2) to finish before the record goes. */
export const TOAST_REMOVE_DELAY = 400;

export function toastDuration(o: Pick<ToastOptions, "tone" | "action" | "duration">): number {
  if (o.duration != null && o.duration > 0) return o.duration;
  if (o.action) return TOAST_ACTION_DURATION;
  return o.tone === "danger" ? TOAST_ERROR_DURATION : TOAST_DURATION;
}

export interface ToastStore {
  add(o: ToastOptions): number;
  dismiss(id: number): void;
  remove(id: number): void;
  get(): readonly ToastRecord[];
  subscribe(listener: () => void): () => void;
}

type Schedule = (fn: () => void, ms: number) => unknown;

export function createToastStore(schedule: Schedule = (fn, ms) => setTimeout(fn, ms)): ToastStore {
  let records: readonly ToastRecord[] = [];
  let next = 1;
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const l of [...listeners]) l();
  };
  const set = (r: readonly ToastRecord[]) => {
    records = r;
    emit();
  };

  const store: ToastStore = {
    add(o) {
      const tone = o.tone ?? "neutral";
      const record: ToastRecord = { id: next++, title: o.title, description: o.description, tone, action: o.action, duration: toastDuration({ ...o, tone }), open: true };
      const list = [...records, record];
      // The oldest open toasts make room; they animate out like any dismissal.
      const open = list.filter((t) => t.open);
      const overflow = new Set(open.slice(0, Math.max(0, open.length - MAX_VISIBLE_TOASTS)).map((t) => t.id));
      set(list.map((t) => (overflow.has(t.id) ? { ...t, open: false } : t)));
      for (const id of overflow) schedule(() => store.remove(id), TOAST_REMOVE_DELAY);
      return record.id;
    },
    dismiss(id) {
      if (!records.some((t) => t.id === id && t.open)) return;
      set(records.map((t) => (t.id === id ? { ...t, open: false } : t)));
      schedule(() => store.remove(id), TOAST_REMOVE_DELAY);
    },
    remove(id) {
      if (records.some((t) => t.id === id)) set(records.filter((t) => t.id !== id));
    },
    get: () => records,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return store;
}
