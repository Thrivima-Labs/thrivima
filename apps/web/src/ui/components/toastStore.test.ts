import { describe, expect, it, vi } from "vitest";
import { createToastStore, MAX_VISIBLE_TOASTS, TOAST_DURATION, TOAST_ERROR_DURATION, TOAST_REMOVE_DELAY, toastDuration } from "./toastStore";

/** A store whose timers run only when the test says so. */
function manualStore() {
  const timers: { fn: () => void; ms: number }[] = [];
  const store = createToastStore((fn, ms) => timers.push({ fn, ms }));
  const flush = () => timers.splice(0).forEach((t) => t.fn());
  return { store, timers, flush };
}

describe("toastDuration", () => {
  it("is 4 s, 8 s for errors, and until dismissed with an action", () => {
    expect(toastDuration({})).toBe(TOAST_DURATION);
    expect(TOAST_DURATION).toBe(4000);
    expect(toastDuration({ tone: "danger" })).toBe(TOAST_ERROR_DURATION);
    expect(TOAST_ERROR_DURATION).toBe(8000);
    expect(toastDuration({ action: { label: "Undo", run: () => {} } })).toBe(10000);
    expect(toastDuration({ tone: "danger", action: { label: "Retry", run: () => {} } })).toBe(10000);
    expect(toastDuration({ duration: Infinity, action: { label: "Undo", run: () => {} } })).toBe(Infinity);
  });
  it("lets the caller choose", () => {
    expect(toastDuration({ duration: 1500 })).toBe(1500);
    expect(toastDuration({ duration: 6000, action: { label: "Undo", run: () => {} } })).toBe(6000);
  });
});

describe("createToastStore", () => {
  it("adds toasts open, in order, with defaults", () => {
    const { store } = manualStore();
    const a = store.add({ title: "Saved" });
    const b = store.add({ title: "Export failed", tone: "danger" });
    expect(a).not.toBe(b);
    expect(store.get().map((t) => [t.title, t.tone, t.open, t.duration])).toEqual([
      ["Saved", "neutral", true, 4000],
      ["Export failed", "danger", true, 8000],
    ]);
  });

  it("keeps at most three open, closing the oldest first", () => {
    const { store, flush } = manualStore();
    for (const title of ["one", "two", "three", "four", "five"]) store.add({ title });
    const open = store.get().filter((t) => t.open).map((t) => t.title);
    expect(open).toEqual(["three", "four", "five"]);
    expect(open.length).toBe(MAX_VISIBLE_TOASTS);
    // The closed ones stay long enough to animate out, then go.
    expect(store.get().length).toBe(5);
    flush();
    expect(store.get().map((t) => t.title)).toEqual(["three", "four", "five"]);
  });

  it("dismisses by marking closed, then removes after the exit animation", () => {
    const { store, timers, flush } = manualStore();
    const id = store.add({ title: "Copied" });
    store.dismiss(id);
    expect(store.get()[0].open).toBe(false);
    expect(timers.map((t) => t.ms)).toEqual([TOAST_REMOVE_DELAY]);
    store.dismiss(id); // a second dismissal schedules nothing new
    expect(timers.length).toBe(1);
    flush();
    expect(store.get()).toEqual([]);
  });

  it("notifies subscribers and keeps snapshots immutable", () => {
    const { store } = manualStore();
    const listener = vi.fn();
    const off = store.subscribe(listener);
    const before = store.get();
    store.add({ title: "A" });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(store.get()).not.toBe(before);
    expect(before).toEqual([]);
    off();
    store.add({ title: "B" });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("ignores unknown ids", () => {
    const { store } = manualStore();
    const listener = vi.fn();
    store.subscribe(listener);
    store.dismiss(42);
    store.remove(42);
    expect(listener).not.toHaveBeenCalled();
  });
});
