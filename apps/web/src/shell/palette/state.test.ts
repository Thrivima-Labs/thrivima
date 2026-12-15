import { afterEach, beforeEach, describe, expect, it } from "vitest";

// state.ts only needs window's listener and timer calls; Node's EventTarget stands in.
const win = Object.assign(new EventTarget(), { setTimeout: globalThis.setTimeout.bind(globalThis) });
(globalThis as unknown as { window: unknown }).window = win;
const { closePalette, openPalette, takeTypeahead } = await import("./state");

function key(k: string, mods: { ctrlKey?: boolean } = {}) {
  const e = new Event("keydown", { cancelable: true });
  Object.assign(e, { key: k, ctrlKey: !!mods.ctrlKey, metaKey: false, altKey: false, isComposing: false });
  win.dispatchEvent(e);
  return e.defaultPrevented;
}

describe("palette typeahead", () => {
  beforeEach(() => openPalette());
  afterEach(() => closePalette());

  it("keeps what is typed before the field focuses, and keeps it from the page", () => {
    expect(key("n")).toBe(true);
    key("e");
    key("x");
    key("Backspace");
    key("w");
    expect(takeTypeahead()).toBe("new");
  });
  it("lets shortcuts and keys after the field took focus through", () => {
    expect(key("k", { ctrlKey: true })).toBe(false);
    expect(key("Enter")).toBe(false);
    takeTypeahead();
    expect(key("a")).toBe(false);
  });
  it("stops when the palette closes", () => {
    closePalette();
    expect(key("a")).toBe(false);
    expect(takeTypeahead()).toBe("");
  });
});
