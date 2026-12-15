import { describe, expect, it, vi } from "vitest";
import type { DisabledProps } from "./inactive";
import { resolveSubmenuPath } from "./MenuEntries";
import { buildMenuModel, flattenMenuItems, radioForValue, resolveMenuItems, type MenuActionItem, type MenuItem, type MenuRadioItem } from "./menuModel";

/** Optional fields of an item, keeping disabled and its reason together as the item types do. */
type Extra<T> = Partial<Omit<T, "disabled" | "disabledReason">> & DisabledProps;

const noop = () => {};
const item = (label: string, extra: Extra<MenuActionItem> = {}): MenuItem => ({ label, onSelect: noop, ...extra });
const sep: MenuItem = { kind: "separator" };
const radio = (value: string, group: string, checked = false, extra: Extra<MenuRadioItem> = {}): MenuRadioItem => ({ kind: "radio", label: value, value, group, checked, onSelect: noop, ...extra });
const types = (items: MenuItem[]) => buildMenuModel(items).entries.map((e) => e.type);

describe("buildMenuModel", () => {
  it("never leads, trails or repeats separators", () => {
    expect(types([sep, item("Cut"), sep, sep, item("Paste"), sep])).toEqual(["item", "separator", "item"]);
    expect(types([sep, sep])).toEqual([]);
  });

  it("drops a label that heads nothing", () => {
    expect(types([{ kind: "label", label: "View" }, sep, item("Fit")])).toEqual(["item"]);
    expect(types([item("Fit"), sep, { kind: "label", label: "Export" }])).toEqual(["item"]);
    expect(types([{ kind: "label", label: "View" }, item("Fit")])).toEqual(["label", "item"]);
  });

  it("keeps a header even when nothing follows it, and never makes it an action", () => {
    const header: MenuItem = { kind: "header", title: "Ada Lovelace", subtitle: "ada@example.com" };
    expect(types([header])).toEqual(["header"]);
    expect(types([header, sep, item("Sign out")])).toEqual(["header", "separator", "item"]);
    expect(flattenMenuItems([header, item("Sign out")]).map((i) => i.label)).toEqual(["Sign out"]);
  });

  it("groups consecutive radio items of one group", () => {
    const { entries } = buildMenuModel([radio("mm", "units"), radio("in", "units", true), radio("a", "other")]);
    expect(entries.map((e) => e.type)).toEqual(["radio-group", "radio-group"]);
    const first = entries[0];
    expect(first.type === "radio-group" && first.items.map((r) => r.value)).toEqual(["mm", "in"]);
    expect(first.type === "radio-group" && first.value).toBe("in");
    const second = entries[1];
    expect(second.type === "radio-group" && second.value).toBe("");
  });

  it("starts a new radio group when another item interrupts the run", () => {
    expect(types([radio("a", "g"), item("x"), radio("b", "g")])).toEqual(["radio-group", "item", "radio-group"]);
  });

  it("reserves the leading column only when something uses it", () => {
    expect(buildMenuModel([item("Cut"), item("Copy")]).indicatorColumn).toBe(false);
    expect(buildMenuModel([item("Cut", { icon: () => null }), item("Copy")]).indicatorColumn).toBe(true);
    expect(buildMenuModel([{ kind: "checkbox", label: "Grid", checked: true, onCheckedChange: noop }]).indicatorColumn).toBe(true);
    expect(buildMenuModel([radio("a", "g")]).indicatorColumn).toBe(true);
  });

  it("gives every entry a unique, stable key", () => {
    const a = buildMenuModel([item("Copy"), item("Copy"), item("Paste", { id: "edit.paste" }), sep, item("Copy")]).entries.map((e) => e.key);
    const b = buildMenuModel([item("Copy"), item("Copy"), item("Paste", { id: "edit.paste" }), sep, item("Copy")]).entries.map((e) => e.key);
    expect(new Set(a).size).toBe(a.length);
    expect(a).toEqual(b);
    expect(a).toContain("edit.paste");
  });
});

describe("radioForValue", () => {
  it("finds the item for a value and ignores disabled ones", () => {
    const select = vi.fn();
    const items = [radio("mm", "u", true), radio("in", "u", false, { disabled: true, disabledReason: "Inches are off" }), radio("cm", "u", false, { onSelect: select })];
    expect(radioForValue(items, "cm")?.label).toBe("cm");
    expect(radioForValue(items, "in")).toBeUndefined();
    expect(radioForValue(items, "ft")).toBeUndefined();
  });
});

describe("resolveMenuItems", () => {
  it("calls a lazy source each time so states are current", () => {
    let n = 0;
    const source = () => [item(`Undo ${++n}`)];
    expect(resolveMenuItems(source)[0]).toMatchObject({ label: "Undo 1" });
    expect(resolveMenuItems(source)[0]).toMatchObject({ label: "Undo 2" });
    const list = [item("Cut")];
    expect(resolveMenuItems(list)).toBe(list);
  });
});

describe("flattenMenuItems", () => {
  it("lists every leaf, submenus included, depth first", () => {
    const items: MenuItem[] = [
      item("Rename"),
      sep,
      { kind: "submenu", label: "Export", items: [item("STEP"), item("STL"), { kind: "label", label: "Mesh" }] },
      { kind: "checkbox", label: "Show grid", checked: false, onCheckedChange: noop },
    ];
    expect(flattenMenuItems(items).map((i) => i.label)).toEqual(["Rename", "STEP", "STL", "Show grid"]);
  });
});

describe("resolveSubmenuPath (mobile drill-down submenus)", () => {
  it("resolves nested submenu items by label or id and falls back cleanly if missing", () => {
    const themes: MenuItem[] = [
      radio("dark", "theme", true),
      radio("light", "theme"),
      radio("google", "theme"),
      radio("pink", "theme"),
    ];
    const items: MenuItem[] = [
      item("Preferences…"),
      { kind: "submenu", label: "Theme", items: themes },
      { kind: "submenu", id: "more", label: "More", items: [{ kind: "submenu", label: "Deep", items: [item("Leaf")] }] },
    ];
    expect(resolveSubmenuPath(items, [])).toEqual({ items, active: null });
    const drilled = resolveSubmenuPath(items, ["Theme"]);
    expect(drilled.active?.label).toBe("Theme");
    expect(drilled.items).toBe(themes);
    const nested = resolveSubmenuPath(items, ["more", "Deep"]);
    expect(nested.active?.label).toBe("Deep");
    expect(nested.items.map((i) => (i.kind === undefined ? i.label : ""))).toEqual(["Leaf"]);
    // Missing segment stops at last valid level rather than returning empty.
    expect(resolveSubmenuPath(items, ["Gone"])).toEqual({ items, active: null });
  });
});
