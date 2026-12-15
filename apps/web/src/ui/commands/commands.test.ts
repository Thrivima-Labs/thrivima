import { describe, expect, it, vi } from "vitest";
import { handleKeyDown, isEditableTarget, type KeyEventLike } from "./dispatcher";
import { ariaKeyShortcuts, formatShortcut, matchesShortcut, parseShortcut, type KeyLike } from "./keys";
import { CommandRegistry } from "./registry";
import type { Command, Scope } from "./types";

// A tiny stand-in for DOM elements: enough of `closest` for the editable-target check.
interface FakeEl { tag: string; classes?: string[]; parent?: FakeEl; isContentEditable?: boolean }
function el(tag: string, opts: Omit<FakeEl, "tag"> = {}) {
  const self: FakeEl = { tag, ...opts };
  const matches = (n: FakeEl, sel: string) =>
    sel.split(",").map((s) => s.trim()).some((s) => (s.startsWith(".") ? (n.classes ?? []).includes(s.slice(1)) : n.tag === s));
  return Object.assign(self, {
    closest(sel: string) {
      for (let n: FakeEl | undefined = self; n; n = n.parent) if (matches(n, sel)) return n;
      return null;
    },
  }) as unknown as FakeEl & EventTarget;
}
const body = el("body");

function key(k: string, mods: Partial<KeyLike> & { code?: string; target?: EventTarget | null; defaultPrevented?: boolean } = {}) {
  const e = {
    key: k, code: mods.code ?? "", ctrlKey: !!mods.ctrlKey, metaKey: !!mods.metaKey, altKey: !!mods.altKey, shiftKey: !!mods.shiftKey,
    target: mods.target === undefined ? body : mods.target, defaultPrevented: !!mods.defaultPrevented,
    preventDefault: vi.fn(), stopPropagation: vi.fn(),
  };
  return e satisfies KeyEventLike;
}

const cmd = (id: string, run: () => void, extra: Partial<Command> = {}): Command => ({ id, label: id, group: "edit", run, ...extra });

function setup(...regs: [Scope, Command[]][]) {
  const reg = new CommandRegistry();
  const off = regs.map(([scope, cmds]) => reg.register(scope, () => cmds));
  return { reg, off };
}

describe("shortcut parsing and matching", () => {
  it("maps Mod to Command on macOS and Ctrl elsewhere", () => {
    expect(matchesShortcut("Mod+K", key("k", { ctrlKey: true }), "other")).toBe(true);
    expect(matchesShortcut("Mod+K", key("k", { metaKey: true }), "other")).toBe(false);
    expect(matchesShortcut("Mod+K", key("k", { metaKey: true }), "mac")).toBe(true);
    expect(matchesShortcut("Mod+K", key("k", { ctrlKey: true }), "mac")).toBe(false);
  });

  it("treats Shift as part of letter and named-key chords", () => {
    expect(matchesShortcut("Shift+E", key("E", { shiftKey: true }), "other")).toBe(true);
    expect(matchesShortcut("Shift+E", key("e"), "other")).toBe(false);
    expect(matchesShortcut("E", key("E", { shiftKey: true }), "other")).toBe(false);
    expect(matchesShortcut("Mod+Z", key("Z", { ctrlKey: true, shiftKey: true }), "other")).toBe(false);
    expect(matchesShortcut("Mod+Shift+Z", key("Z", { ctrlKey: true, shiftKey: true }), "other")).toBe(true);
    expect(matchesShortcut("Escape", key("Escape", { shiftKey: true }), "other")).toBe(false);
  });

  it("ignores Shift for punctuation that already implies it", () => {
    expect(matchesShortcut("?", key("?", { shiftKey: true }), "other")).toBe(true);
    expect(matchesShortcut("?", key("?"), "other")).toBe(true);
  });

  it("matches code-based chords such as Shift+Digit1", () => {
    expect(matchesShortcut("Shift+Digit1", key("!", { shiftKey: true, code: "Digit1" }), "other")).toBe(true);
    expect(matchesShortcut("Shift+Digit1", key("1", { code: "Digit1" }), "other")).toBe(false);
  });

  it("falls back to the physical key on non-Latin layouts only", () => {
    expect(matchesShortcut("Mod+Z", key("я", { ctrlKey: true, code: "KeyZ" }), "other")).toBe(true);
    // AZERTY: the key labelled W sits where QWERTY has Z; it must not undo.
    expect(matchesShortcut("Mod+Z", key("w", { ctrlKey: true, code: "KeyZ" }), "other")).toBe(false);
  });

  it("lets a Delete binding answer Backspace, but not the other way round", () => {
    for (const platform of ["mac", "other"] as const) {
      expect(matchesShortcut("Delete", key("Delete"), platform)).toBe(true);
      expect(matchesShortcut("Delete", key("Backspace"), platform)).toBe(true);
      expect(matchesShortcut("Delete", key("Backspace", { shiftKey: true }), platform)).toBe(false);
      expect(matchesShortcut("Shift+Delete", key("Backspace", { shiftKey: true }), platform)).toBe(true);
    }
    expect(matchesShortcut("Backspace", key("Delete"), "other")).toBe(false);
    expect(formatShortcut("Delete", "mac")).toBe("⌫");
  });

  it("normalises key names and rejects unknown modifiers", () => {
    expect(parseShortcut("Esc").key).toBe("Escape");
    expect(parseShortcut("f1").key).toBe("F1");
    expect(parseShortcut("Mod++").key).toBe("+");
    expect(() => parseShortcut("Hyper+K")).toThrow(/Unknown modifier/);
  });

  it("formats for display and for aria-keyshortcuts", () => {
    expect(formatShortcut("Mod+Shift+Z", "other")).toBe("Ctrl+Shift+Z");
    expect(formatShortcut("Mod+Shift+Z", "mac")).toBe("⇧⌘Z");
    expect(formatShortcut("Shift+Digit1", "other")).toBe("Shift+1");
    expect(formatShortcut("Escape", "other")).toBe("Esc");
    expect(formatShortcut("Minus", "other")).toBe("−");
    expect(formatShortcut("Mod+Minus", "mac")).toBe("⌘−");
    expect(ariaKeyShortcuts("Mod+K", "mac")).toBe("Meta+K");
    expect(ariaKeyShortcuts("Mod+Shift+Z", "other")).toBe("Control+Shift+Z");
  });
});

describe("scope precedence", () => {
  it("runs the innermost definition: sketch, then dialog, then tab, then document, then app", () => {
    const calls: string[] = [];
    // Registered out of order on purpose: precedence comes from the scope, not from mount order.
    const scopes: Scope[] = ["dialog", "app", "sketch", "document", "tab"];
    const { reg, off } = setup(...scopes.map((s) => [s, [cmd("edit.undo", () => calls.push(s))]] as [Scope, Command[]]));
    for (const s of ["sketch", "dialog", "tab", "document", "app"] as Scope[]) {
      expect(reg.run("edit.undo")).toBe(true);
      off[scopes.indexOf(s)]();
    }
    expect(calls).toEqual(["sketch", "dialog", "tab", "document", "app"]);
    expect(reg.run("edit.undo")).toBe(false);
  });

  it("does not depend on registration order across scopes", () => {
    const calls: string[] = [];
    const { reg } = setup(["sketch", [cmd("edit.undo", () => calls.push("sketch"))]], ["document", [cmd("edit.undo", () => calls.push("document"))]]);
    reg.run("edit.undo");
    expect(calls).toEqual(["sketch"]);
  });

  it("lets the most recent registration win within one scope", () => {
    const calls: string[] = [];
    const { reg, off } = setup(["tab", [cmd("x", () => calls.push("first"))]], ["tab", [cmd("x", () => calls.push("second"))]]);
    reg.run("x");
    off[1]();
    reg.run("x");
    expect(calls).toEqual(["second", "first"]);
  });

  it("does not fall through to an outer scope when the inner command is disabled (SK-5)", () => {
    const document = vi.fn();
    const { reg } = setup(["document", [cmd("edit.undo", document)]], ["sketch", [cmd("edit.undo", vi.fn(), { enabled: () => false })]]);
    expect(reg.run("edit.undo")).toBe(false);
    expect(document).not.toHaveBeenCalled();
  });

  it("lists one command per id, innermost first", () => {
    const { reg } = setup(
      ["document", [cmd("edit.undo", vi.fn(), { label: "Undo change" }), cmd("app.palette", vi.fn())]],
      ["sketch", [cmd("edit.undo", vi.fn(), { label: "Undo sketch step" })]],
    );
    expect(reg.list().map((c) => c.label)).toEqual(["Undo sketch step", "app.palette"]);
    expect(reg.list((c) => c.id.startsWith("app.")).map((c) => c.id)).toEqual(["app.palette"]);
  });

  it("reads commands through the getter, so a mounted owner always runs its latest closure", () => {
    const reg = new CommandRegistry();
    let n = 0;
    let current = [cmd("count", () => (n += 1))];
    reg.register("tab", () => current);
    current = [cmd("count", () => (n += 10))];
    reg.run("count");
    expect(n).toBe(10);
  });

  it("notifies subscribers on register, unregister and notify()", () => {
    const reg = new CommandRegistry();
    const l = vi.fn();
    reg.subscribe(l);
    const off = reg.register("app", () => []);
    reg.notify();
    off();
    expect(l).toHaveBeenCalledTimes(3);
  });
});

describe("keyboard dispatcher", () => {
  it("runs the innermost binding and stops only that event", () => {
    const sketch = vi.fn(), document = vi.fn();
    const { reg } = setup(["document", [cmd("edit.undo", document, { shortcut: "Mod+Z" })]], ["sketch", [cmd("edit.undo", sketch, { shortcut: "Mod+Z" })]]);
    const e = key("z", { ctrlKey: true });
    expect(handleKeyDown(e, reg, "other")).toBe(true);
    expect(sketch).toHaveBeenCalledOnce();
    expect(document).not.toHaveBeenCalled();
    expect(e.preventDefault).toHaveBeenCalled();
    expect(e.stopPropagation).toHaveBeenCalled();
  });

  it("lets keys the inner scope does not bind reach outer scopes (Ctrl+K in a sketch, AX-13)", () => {
    const palette = vi.fn();
    const { reg } = setup(
      ["document", [cmd("app.palette", palette, { shortcut: "Mod+K", allowInInput: true })]],
      ["sketch", [cmd("sketch.tool.line", vi.fn(), { shortcut: "L" }), cmd("edit.undo", vi.fn(), { shortcut: "Mod+Z" })]],
    );
    expect(handleKeyDown(key("k", { ctrlKey: true }), reg, "other")).toBe(true);
    expect(palette).toHaveBeenCalledOnce();
  });

  it("leaves unhandled keys alone: no preventDefault, no stopPropagation", () => {
    const { reg } = setup(["sketch", [cmd("sketch.tool.line", vi.fn(), { shortcut: "L" })]]);
    const e = key("x");
    expect(handleKeyDown(e, reg, "other")).toBe(false);
    expect(e.preventDefault).not.toHaveBeenCalled();
    expect(e.stopPropagation).not.toHaveBeenCalled();
  });

  it("ignores editable targets unless the command allows input", () => {
    const undo = vi.fn(), palette = vi.fn();
    const { reg } = setup(["document", [cmd("edit.undo", undo, { shortcut: "Mod+Z" }), cmd("app.palette", palette, { shortcut: "Mod+K", allowInInput: true })]]);
    const editor = el("div", { classes: ["cm-content"], isContentEditable: true, parent: el("div", { classes: ["cm-editor"] }) });
    for (const target of [el("input"), el("textarea"), el("select"), editor, el("span", { parent: el("div", { classes: ["cm-editor"] }) })]) {
      const z = key("z", { ctrlKey: true, target });
      expect(handleKeyDown(z, reg, "other")).toBe(false);
      expect(z.preventDefault).not.toHaveBeenCalled();
      expect(z.stopPropagation).not.toHaveBeenCalled();
      expect(handleKeyDown(key("k", { ctrlKey: true, target }), reg, "other")).toBe(true);
    }
    expect(undo).not.toHaveBeenCalled();
    expect(palette).toHaveBeenCalledTimes(5);
  });

  it("finds an outer command that allows input when the inner one does not", () => {
    const inner = vi.fn(), outer = vi.fn();
    const { reg } = setup(["document", [cmd("app.help", outer, { shortcut: "F1", allowInInput: true })]], ["sketch", [cmd("sketch.help", inner, { shortcut: "F1" })]]);
    handleKeyDown(key("F1", { target: el("input") }), reg, "other");
    expect(outer).toHaveBeenCalledOnce();
    expect(inner).not.toHaveBeenCalled();
  });

  it("treats a disabled innermost binding as owning the key without consuming it", () => {
    const document = vi.fn();
    const { reg } = setup(["document", [cmd("edit.undo", document, { shortcut: "Mod+Z" })]], ["sketch", [cmd("edit.undo", vi.fn(), { shortcut: "Mod+Z", enabled: () => false })]]);
    const e = key("z", { ctrlKey: true });
    expect(handleKeyDown(e, reg, "other")).toBe(false);
    expect(document).not.toHaveBeenCalled();
    expect(e.preventDefault).not.toHaveBeenCalled();
  });

  it("lets a disabled inner command that allows input block an outer one in text fields too", () => {
    const help = vi.fn();
    const { reg } = setup(
      ["document", [cmd("app.help", help, { shortcut: "F1", allowInInput: true })]],
      ["sketch", [cmd("app.help", vi.fn(), { shortcut: "F1", allowInInput: true, enabled: () => false })]],
    );
    for (const target of [body, el("input")]) {
      const e = key("F1", { target });
      expect(handleKeyDown(e, reg, "other")).toBe(false);
      expect(e.preventDefault).not.toHaveBeenCalled();
    }
    expect(reg.run("app.help")).toBe(false);
    expect(help).not.toHaveBeenCalled();
  });

  it("matches extra bindings in `keys`", () => {
    const redo = vi.fn();
    const { reg } = setup(["sketch", [cmd("edit.redo", redo, { shortcut: "Mod+Shift+Z", keys: ["Mod+Y"] })]]);
    handleKeyDown(key("y", { ctrlKey: true }), reg, "other");
    handleKeyDown(key("Z", { ctrlKey: true, shiftKey: true }), reg, "other");
    expect(redo).toHaveBeenCalledTimes(2);
  });

  it("skips events a component already handled", () => {
    const run = vi.fn();
    const { reg } = setup(["app", [cmd("app.palette", run, { shortcut: "Mod+K", allowInInput: true })]]);
    expect(handleKeyDown(key("k", { ctrlKey: true, defaultPrevented: true }), reg, "other")).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  it("survives a malformed shortcut in another command", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const run = vi.fn();
    const { reg } = setup(["app", [cmd("app.palette", run, { shortcut: "Mod+K" })]], ["tab", [cmd("bad", vi.fn(), { shortcut: "Hyper+K" })]]);
    expect(handleKeyDown(key("k", { ctrlKey: true }), reg, "other")).toBe(true);
    expect(run).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it("recognises editable targets and ignores non-elements", () => {
    expect(isEditableTarget(el("input"))).toBe(true);
    expect(isEditableTarget(el("div", { isContentEditable: true }))).toBe(true);
    expect(isEditableTarget(el("button"))).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
    expect(isEditableTarget({} as EventTarget)).toBe(false);
  });
});
