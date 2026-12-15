import { afterEach, describe, expect, it, vi } from "vitest";
import { handleKeyDown, type KeyEventLike } from "./dispatcher";
import { cleanKeymap, effectiveShortcut, getKeymap, resetKeymap, setBindings, type Keymap } from "./keymap";
import { formatShortcut, type KeyLike } from "./keys";
import { CommandRegistry, registry } from "./registry";
import type { Command } from "./types";

const body = { closest: () => null } as unknown as EventTarget;
function key(k: string, mods: Partial<KeyLike> = {}): KeyEventLike {
  return {
    key: k, code: mods.code ?? "", ctrlKey: !!mods.ctrlKey, metaKey: !!mods.metaKey, altKey: !!mods.altKey, shiftKey: !!mods.shiftKey,
    target: body, defaultPrevented: false, preventDefault: vi.fn(), stopPropagation: vi.fn(),
  };
}

function setup(commands: Command[], km: Keymap = {}) {
  let map = km;
  const reg = new CommandRegistry(() => map);
  reg.register("tab", () => commands);
  return { reg, set: (next: Keymap) => (map = next) };
}

describe("the user's keymap in the registry", () => {
  it("matches the user's key instead of the built-in one", () => {
    const run = vi.fn();
    const { reg } = setup([{ id: "feature.extrude", label: "Extrude", group: "feature", shortcut: "Shift+E", run }], { "feature.extrude": ["Mod+Shift+E"] });
    expect(reg.match(key("E", { shiftKey: true }), "other", false)).toBeUndefined();
    expect(reg.match(key("E", { shiftKey: true, ctrlKey: true }), "other", false)?.id).toBe("feature.extrude");
    expect(handleKeyDown(key("E", { shiftKey: true, ctrlKey: true }), reg, "other")).toBe(true);
    expect(run).toHaveBeenCalledOnce();
  });

  it("a removed shortcut no longer matches, hidden extra keys included", () => {
    const { reg } = setup([{ id: "edit.redo", label: "Redo", group: "edit", shortcut: "Mod+Shift+Z", keys: ["Mod+Y"], run: () => undefined }], { "edit.redo": [] });
    expect(reg.match(key("Z", { ctrlKey: true, shiftKey: true }), "other", false)).toBeUndefined();
    expect(reg.match(key("y", { ctrlKey: true }), "other", false)).toBeUndefined();
    expect(reg.resolve("edit.redo")?.shortcut).toBeUndefined();
    expect(reg.resolve("edit.redo")?.keys).toBeUndefined();
  });

  it("the user's keys replace the hidden ones too; the first is the one shown", () => {
    const { reg } = setup([{ id: "edit.redo", label: "Redo", group: "edit", shortcut: "Mod+Shift+Z", keys: ["Mod+Y"], run: () => undefined }], { "edit.redo": ["Alt+R", "Alt+Shift+R"] });
    expect(reg.match(key("y", { ctrlKey: true }), "other", false)).toBeUndefined();
    expect(reg.match(key("R", { altKey: true, shiftKey: true }), "other", false)?.id).toBe("edit.redo");
    const c = reg.resolve("edit.redo")!;
    expect([c.shortcut, c.keys]).toEqual(["Alt+R", ["Alt+Shift+R"]]);
  });

  it("every way of listing shows the user's key and keeps the default for Reset", () => {
    const { reg } = setup([{ id: "view.fit", label: "Fit", group: "view", shortcut: "F", run: () => undefined }], { "view.fit": ["Shift+F"] });
    expect(reg.resolve("view.fit")?.shortcut).toBe("Shift+F");
    expect(reg.list()[0].shortcut).toBe("Shift+F");
    expect(reg.entries()[0].command.shortcut).toBe("Shift+F");
    expect(reg.all()[0].command.shortcut).toBe("Shift+F");
    expect(reg.resolve("view.fit")?.defaults).toEqual({ shortcut: "F", keys: undefined });
    expect(formatShortcut(reg.resolve("view.fit")!.shortcut!, "other")).toBe("Shift+F");
  });

  it("leaves unchanged commands as they are, and keeps one copy per change", () => {
    const fit: Command = { id: "view.fit", label: "Fit", group: "view", shortcut: "F", run: () => undefined };
    const top: Command = { id: "view.top", label: "Top", group: "view", shortcut: "Shift+Digit5", run: () => undefined };
    const { reg, set } = setup([fit, top], { "view.fit": ["Shift+F"] });
    expect(reg.resolve("view.top")).toBe(top);
    expect(reg.resolve("view.top")?.defaults).toBeUndefined();
    const a = reg.resolve("view.fit");
    expect(reg.resolve("view.fit")).toBe(a);
    set({ "view.fit": ["G"] });
    expect(reg.resolve("view.fit")?.shortcut).toBe("G");
    set({});
    expect(reg.resolve("view.fit")).toBe(fit);
  });

  it("a sketch command's new key still wins over the tab's while sketching", () => {
    const tab = vi.fn();
    const sketch = vi.fn();
    let map: Keymap = { "sketch.tool.line": ["K"] };
    const reg = new CommandRegistry(() => map);
    reg.register("tab", () => [{ id: "view.k", label: "K view", group: "view", shortcut: "K", run: tab }]);
    reg.register("sketch", () => [{ id: "sketch.tool.line", label: "Line", group: "sketch", shortcut: "L", run: sketch }]);
    handleKeyDown(key("k"), reg, "other");
    expect(sketch).toHaveBeenCalledOnce();
    expect(tab).not.toHaveBeenCalled();
    map = {};
    handleKeyDown(key("k"), reg, "other");
    expect(tab).toHaveBeenCalledOnce();
  });
});

describe("keymap storage", () => {
  afterEach(() => {
    resetKeymap();
    vi.unstubAllGlobals();
  });

  it("keeps only usable entries", () => {
    expect(cleanKeymap({ a: ["Mod+K", "Bogus+K", 3, "Mod+K"], b: "Mod+J", c: [] })).toEqual({ a: ["Mod+K"], c: [] });
    expect(cleanKeymap(null)).toEqual({});
    expect(cleanKeymap(["Mod+K"])).toEqual({});
  });

  it("says which key to show: the user's, none when removed, else the built-in one", () => {
    expect(effectiveShortcut("x", "F", {})).toBe("F");
    expect(effectiveShortcut("x", "F", { x: ["G", "H"] })).toBe("G");
    expect(effectiveShortcut("x", "F", { x: [] })).toBeUndefined();
    expect(effectiveShortcut("x", undefined, {})).toBeUndefined();
  });

  it("saves to graphicad.pref.keymap, only what changed, and tells the app registry", () => {
    const data = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
    });
    const before = registry.getVersion();
    setBindings("view.fit", ["Shift+F"]);
    expect(registry.getVersion()).toBeGreaterThan(before);
    expect(JSON.parse(data.get("graphicad.pref.keymap")!)).toEqual({ "view.fit": ["Shift+F"] });
    setBindings("edit.redo", []);
    expect(getKeymap()).toEqual({ "view.fit": ["Shift+F"], "edit.redo": [] });
    setBindings("view.fit", null);
    expect(JSON.parse(data.get("graphicad.pref.keymap")!)).toEqual({ "edit.redo": [] });
    resetKeymap();
    expect(data.has("graphicad.pref.keymap")).toBe(false);
    expect(getKeymap()).toEqual({});
  });
});
