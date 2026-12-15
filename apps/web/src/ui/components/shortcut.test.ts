import { describe, expect, it } from "vitest";
import { ariaKeyshortcuts, formatShortcut, shortcutKeys, spokenShortcut } from "./shortcut";

describe("formatShortcut", () => {
  it("renders Mod as Ctrl elsewhere and ⌘ on macOS", () => {
    expect(formatShortcut("Mod+K", "other")).toBe("Ctrl+K");
    expect(formatShortcut("Mod+K", "mac")).toBe("⌘K");
  });
  it("uses Apple's modifier order on macOS", () => {
    expect(formatShortcut("Mod+Shift+Z", "mac")).toBe("⇧⌘Z");
    expect(formatShortcut("Ctrl+Alt+Shift+Mod+P", "mac")).toBe("⌃⌥⇧⌘P");
  });
  it("shows digits bound by code and named keys readably", () => {
    expect(formatShortcut("Shift+Digit1", "other")).toBe("Shift+1");
    expect(formatShortcut("Escape", "other")).toBe("Esc");
    expect(formatShortcut("Delete", "mac")).toBe("⌫");
    expect(formatShortcut("Delete", "other")).toBe("Del");
    expect(formatShortcut("Alt+ArrowUp", "other")).toBe("Alt+↑");
  });
});

describe("shortcutKeys", () => {
  it("splits a combo into one chip per key", () => {
    expect(shortcutKeys("Mod+Shift+Z", "other")).toEqual(["Ctrl", "Shift", "Z"]);
    expect(shortcutKeys("Mod+Shift+Z", "mac")).toEqual(["⇧", "⌘", "Z"]);
    expect(shortcutKeys("F", "other")).toEqual(["F"]);
    expect(shortcutKeys("?", "mac")).toEqual(["?"]);
  });
  it("keeps multi-letter key names in one chip", () => {
    expect(shortcutKeys("Shift+Escape", "mac")).toEqual(["⇧", "Esc"]);
    expect(shortcutKeys("Mod+Enter", "other")).toEqual(["Ctrl", "Enter"]);
    expect(shortcutKeys("F1", "other")).toEqual(["F1"]);
  });
  it("handles the plus key itself", () => {
    expect(shortcutKeys("Mod++", "other")).toEqual(["Ctrl", "+"]);
    expect(shortcutKeys("Mod++", "mac")).toEqual(["⌘", "+"]);
  });
});

describe("ariaKeyshortcuts", () => {
  it("uses the ARIA key names", () => {
    expect(ariaKeyshortcuts("Mod+Shift+Z", "other")).toBe("Control+Shift+Z");
    expect(ariaKeyshortcuts("Mod+K", "mac")).toBe("Meta+K");
    expect(ariaKeyshortcuts("Shift+Digit1", "other")).toBe("Shift+1");
    expect(ariaKeyshortcuts("Escape", "other")).toBe("Escape");
  });
});

describe("spokenShortcut", () => {
  it("names modifiers the way the platform does", () => {
    expect(spokenShortcut("Mod+Shift+Z", "other")).toBe("Control+Shift+Z");
    expect(spokenShortcut("Mod+Shift+Z", "mac")).toBe("Shift+Command+Z");
    expect(spokenShortcut("Alt+F", "mac")).toBe("Option+F");
  });
  it("spells out symbols", () => {
    expect(spokenShortcut("Alt+ArrowUp", "other")).toBe("Alt+Up Arrow");
    expect(spokenShortcut("Escape", "mac")).toBe("Escape");
    expect(spokenShortcut("?", "other")).toBe("Question mark");
    expect(spokenShortcut("Minus", "other")).toBe("Minus");
    expect(shortcutKeys("Mod+Minus", "other")).toEqual(["Ctrl", "−"]);
  });
});
