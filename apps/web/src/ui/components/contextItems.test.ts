import { describe, expect, it, vi } from "vitest";
import { CommandRegistry } from "../commands/registry";
import { getSuggestions } from "../commands/suggest";
import type { Command, CommandContext } from "../commands/types";
import { commandItem, commandItems, contextMenuItems, MAX_SUGGESTED, standardItems, suggestionItems } from "./contextItems";
import { isContextMenuKey, isKeyboardContextMenu, longPress } from "./contextMenuInput";
import { buildMenuModel, type MenuActionItem, type MenuItem } from "./menuModel";

const cmd = (id: string, extra: Partial<Command> = {}): Command => ({ id, label: id, group: "feature", run: () => {}, ...extra });
const labels = (items: MenuItem[]) =>
  buildMenuModel(items).entries.map((e) => (e.type === "item" ? e.item.label : e.type === "label" ? `[${e.item.label}]` : e.type === "separator" ? "---" : e.type));
const edges: CommandContext = { selection: [{ kind: "edge", ref: "edge:1" }] };

describe("commandItem", () => {
  it("resolves an id in the registry and runs its latest definition", () => {
    const reg = new CommandRegistry();
    const first = vi.fn();
    const latest = vi.fn();
    let run = first;
    reg.register("tab", () => [cmd("feature.fillet", { label: "Fillet", shortcut: "Shift+F", run })]);
    const item = commandItem("feature.fillet", { registry: reg, args: { radius: 2 } })!;
    expect(item).toMatchObject({ id: "feature.fillet", label: "Fillet", shortcut: "Shift+F" });
    run = latest;
    reg.notify();
    item.onSelect();
    expect(first).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledWith({ radius: 2 });
  });

  it("is null for a missing command or one whose when() fails, and disabled with its reason otherwise", () => {
    const reg = new CommandRegistry();
    reg.register("tab", () => [
      cmd("feature.fillet", { when: (c) => c.selection?.[0]?.kind === "edge" }),
      cmd("edit.rename", { enabled: () => false, disabledReason: () => "You can only view this document" }),
      cmd("edit.delete", { enabled: () => false }),
    ]);
    expect(commandItem("nope", { registry: reg })).toBeNull();
    expect(commandItem("feature.fillet", { registry: reg, ctx: { selection: [{ kind: "face" }] } })).toBeNull();
    expect(commandItem("feature.fillet", { registry: reg, ctx: edges })).not.toBeNull();
    expect(commandItem("edit.rename", { registry: reg })).toMatchObject({ disabled: true, disabledReason: "You can only view this document" });
    // Never silently disabled (plan 2.6).
    expect(commandItem("edit.delete", { registry: reg })).toMatchObject({ disabled: true, disabledReason: "Not available right now" });
    expect(commandItems(["nope", "edit.rename", "edit.delete"], { registry: reg })).toHaveLength(2);
  });
});

describe("suggestionItems", () => {
  it("is a 'Suggested' heading, at most three items and a separator, or nothing", () => {
    const reg = new CommandRegistry();
    reg.register("tab", () => ["a", "b", "c", "d"].map((id, i) => cmd(id, { suggest: () => 1 - i / 10 })));
    expect(suggestionItems([], reg)).toEqual([]);
    const items = suggestionItems(getSuggestions("tab", {}, 5, reg), reg);
    expect(labels([...items, { label: "Own", onSelect: () => {} }])).toEqual(["[Suggested]", "a", "b", "c", "---", "Own"]);
    expect(MAX_SUGGESTED).toBe(3);
  });
});

describe("standardItems", () => {
  it("keeps the fixed order and puts Delete last, in the danger colour", () => {
    const noop = () => {};
    const items = standardItems({ remove: noop, help: noop, visibility: { hidden: true, toggle: noop }, copyName: "Extrude 1", rename: noop });
    expect(labels(items)).toEqual(["Rename", "Copy name", "Show", "How this tool works", "---", "Delete"]);
    const del = items.at(-1) as MenuActionItem;
    expect(del).toMatchObject({ danger: true, shortcut: "Delete" });
    expect(labels(standardItems({ visibility: { hidden: false, toggle: noop } }))).toEqual(["Hide"]);
  });

  it("disables the editing items with the read-only reason, not Copy name or Show", () => {
    const noop = () => {};
    const items = standardItems({ rename: noop, copyName: "Part 1", visibility: { hidden: false, toggle: noop }, remove: noop, readOnlyReason: "You can only view this document" }) as MenuActionItem[];
    const byLabel = Object.fromEntries(items.filter((i) => "label" in i).map((i) => [i.label, i]));
    expect(byLabel.Rename).toMatchObject({ disabled: true, disabledReason: "You can only view this document" });
    expect(byLabel.Delete).toMatchObject({ disabled: true });
    expect(byLabel["Copy name"].disabled).toBeUndefined();
    expect(byLabel.Hide.disabled).toBeUndefined();
  });
});

describe("contextMenuItems", () => {
  const reg = new CommandRegistry();
  reg.register("tab", () => [
    cmd("feature.fillet", { label: "Fillet", when: (c) => c.selection?.[0]?.kind === "edge", suggest: () => 0.9 }),
    cmd("feature.chamfer", { label: "Chamfer", when: (c) => c.selection?.[0]?.kind === "edge", suggest: () => 0.7 }),
  ]);
  const noop = () => {};

  it("orders Suggested, own actions, then the generic items, with no stray separators", () => {
    const items = contextMenuItems({
      registry: reg,
      suggested: { scope: "tab", ctx: edges },
      actions: [{ label: "Select tangent edges", onSelect: noop }, false, null],
      standard: { rename: noop, remove: noop },
    });
    expect(labels(items)).toEqual(["[Suggested]", "Fillet", "Chamfer", "---", "Select tangent edges", "---", "Rename", "---", "Delete"]);
  });

  it("can leave out own actions the suggestions already offer", () => {
    const own = commandItems(["feature.fillet", "feature.chamfer"], { registry: reg, ctx: edges });
    const items = contextMenuItems({ registry: reg, suggested: getSuggestions("tab", edges, 1, reg), actions: own, dedupe: true });
    expect(labels(items)).toEqual(["[Suggested]", "Fillet", "---", "Chamfer"]);
  });

  it("works with nothing to suggest and no generic block", () => {
    expect(labels(contextMenuItems({ registry: reg, suggested: { scope: "tab", ctx: {} }, actions: [{ label: "Fit", onSelect: noop }] }))).toEqual(["Fit"]);
  });
});

describe("keyboard and touch input", () => {
  const key = (k: string, mods: Partial<Record<"shiftKey" | "ctrlKey" | "altKey" | "metaKey", boolean>> = {}) => ({ key: k, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, ...mods });

  it("knows Shift+F10 and the context-menu key, and nothing else", () => {
    expect(isContextMenuKey(key("ContextMenu"))).toBe(true);
    expect(isContextMenuKey(key("F10", { shiftKey: true }))).toBe(true);
    expect(isContextMenuKey(key("F10"))).toBe(false);
    expect(isContextMenuKey(key("F10", { shiftKey: true, ctrlKey: true }))).toBe(false);
  });

  it("tells a keyboard contextmenu event from a right-click", () => {
    expect(isKeyboardContextMenu({ button: -1, clientX: 368, clientY: 278 })).toBe(true);
    expect(isKeyboardContextMenu({ button: 0, clientX: 0, clientY: 0 })).toBe(true);
    expect(isKeyboardContextMenu({ button: 2, clientX: 120, clientY: 40 })).toBe(false);
  });

  it("long-press fires for a still finger only, and never for a mouse", () => {
    vi.useFakeTimers();
    const fired = vi.fn();
    const h = longPress(fired, { delay: 500, tolerance: 8 });
    const at = (x: number, y: number, pointerType = "touch") => ({ pointerType, pointerId: 1, clientX: x, clientY: y });
    // swallowNextClick listens on window; give Node a stand-in.
    vi.stubGlobal("window", { addEventListener: vi.fn(), removeEventListener: vi.fn() });
    h.onPointerDown(at(10, 10, "mouse"));
    vi.advanceTimersByTime(600);
    expect(fired).not.toHaveBeenCalled();
    h.onPointerDown(at(10, 10));
    h.onPointerMove(at(30, 10));
    vi.advanceTimersByTime(600);
    expect(fired).not.toHaveBeenCalled();
    h.onPointerDown(at(10, 10));
    h.onPointerMove(at(14, 12));
    vi.advanceTimersByTime(600);
    expect(fired).toHaveBeenCalledWith({ x: 10, y: 10 });
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
});
