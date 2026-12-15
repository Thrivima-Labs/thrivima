import { describe, expect, it, vi } from "vitest";
import type { DisabledProps } from "./inactive";
import type { ToolbarGroup, ToolbarItem } from "./Toolbar";
import {
  itemMenuForm,
  layoutToolbar,
  type LayoutMetrics,
  type MeasuredGroup,
  type MeasuredItem,
  overflowMenuItems,
  rowWidth,
  splitCurrent,
  splitMenuItems,
  type ToolbarPriority,
} from "./toolbarLayout";

const M: LayoutMetrics = { gap: 2, separator: 13, more: 60 };

const tool = (id: string, priority: ToolbarPriority, full: number, extra: Partial<MeasuredItem> = {}): MeasuredItem => ({
  id,
  priority,
  full,
  compact: 32,
  ...extra,
});
const group = (id: string, priority: ToolbarPriority, items: MeasuredItem[]): MeasuredGroup => ({ id, priority, items });

/** The W2 Component row with label widths close to Inter 12/500. */
function partStudio(): MeasuredGroup[] {
  return [
    group("sketch", 1, [tool("sketch", 1, 74, { keepLabel: true })]),
    group("create", 1, [tool("extrude", 1, 98, { compact: 48 }), tool("revolve", 1, 82), tool("sweep", 2, 72), tool("loft", 3, 60), tool("thicken", 3, 84)]),
    group("detail", 1, [tool("fillet", 1, 70), tool("chamfer", 1, 86), tool("shell", 2, 66), tool("draft", 3, 66), tool("hole", 1, 62), tool("thread", 4, 128)]),
    group("pattern", 2, [tool("pattern", 2, 132, { compact: 48 }), tool("mirror", 2, 72)]),
    group("body", 3, [tool("boolean", 3, 92, { compact: 46 }), tool("split", 3, 60), tool("transform", 3, 98)]),
    group("reference", 3, [tool("plane", 3, 80, { compact: 48 })]),
    group("sheet", 4, [tool("sheetmetal", 4, 120, { compact: 48 })]),
    group("code", 4, [tool("code", 4, 100, { compact: 48 })]),
  ];
}

const ids = (s: ReadonlySet<string>) => [...s].sort();
const P1 = ["sketch", "extrude", "revolve", "fillet", "chamfer", "hole"];

describe("rowWidth", () => {
  it("adds gaps inside groups, separators between them, and More with its separator", () => {
    const groups = [group("a", 2, [tool("a1", 2, 50), tool("a2", 2, 40)]), group("b", 2, [tool("b1", 2, 30)])];
    expect(rowWidth(groups, new Set(), new Set(), M)).toBe(50 + 2 + 40 + 13 + 30);
    expect(rowWidth(groups, new Set(["a1"]), new Set(), M)).toBe(32 + 2 + 40 + 13 + 30);
    expect(rowWidth(groups, new Set(), new Set(["b1"]), M)).toBe(50 + 2 + 40 + 13 + 60);
    // Everything in More: just the button, no separator before it.
    expect(rowWidth(groups, new Set(), new Set(["a1", "a2", "b1"]), M)).toBe(60);
  });

  it("skips empty groups", () => {
    const groups = [group("a", 2, []), group("b", 2, [tool("b1", 2, 30)])];
    expect(rowWidth(groups, new Set(), new Set(), M)).toBe(30);
  });
});

describe("layoutToolbar", () => {
  it("collapses nothing before the row is measured", () => {
    const l = layoutToolbar(partStudio(), null, M);
    expect(l.step).toBe(0);
    expect(l.compact.size + l.overflow.size).toBe(0);
  });

  it("keeps every label when the row fits", () => {
    const full = rowWidth(partStudio(), new Set(), new Set(), M);
    const l = layoutToolbar(partStudio(), full, M);
    expect(l).toMatchObject({ step: 0, fits: true, width: full });
  });

  it("step 1 drops labels below priority 1 only", () => {
    const groups = partStudio();
    const full = rowWidth(groups, new Set(), new Set(), M);
    const l = layoutToolbar(groups, full - 1, M);
    expect(l.step).toBe(1);
    expect(ids(l.compact)).toEqual(["boolean", "code", "draft", "loft", "mirror", "pattern", "plane", "sheetmetal", "shell", "split", "sweep", "thicken", "thread", "transform"]);
    expect(l.overflow.size).toBe(0);
    for (const id of P1) expect(l.compact.has(id)).toBe(false);
  });

  it("step 2 drops priority-1 labels except the kept ones", () => {
    const groups = partStudio();
    const step1 = new Set(["boolean", "code", "draft", "loft", "mirror", "pattern", "plane", "sheetmetal", "shell", "split", "sweep", "thicken", "thread", "transform"]);
    const l = layoutToolbar(groups, rowWidth(groups, step1, new Set(), M) - 1, M);
    expect(l.step).toBe(2);
    expect(l.compact.has("sketch")).toBe(false);
    for (const id of ["extrude", "revolve", "fillet", "chamfer", "hole"]) expect(l.compact.has(id)).toBe(true);
    expect(l.overflow.size).toBe(0);
  });

  it("step 3 moves the least important groups first, rightmost among equals, and pays for More", () => {
    const groups = partStudio();
    const allCompact = new Set(groups.flatMap((g) => g.items.filter((i) => !i.keepLabel).map((i) => i.id)));
    const icons = rowWidth(groups, allCompact, new Set(), M);
    // Just too narrow for every icon. Moving the code group (priority 4, rightmost)
    // alone saves 61 px but More costs 73, so sheet metal (also 4) has to go as well.
    let l = layoutToolbar(groups, icons - 1, M);
    expect(l.step).toBe(3);
    expect(ids(l.overflow)).toEqual(["code", "sheetmetal"]);
    expect(l.width).toBe(icons - 2 * (48 + 13) + (13 + 60));
    expect(l.fits).toBe(true);
    // Narrower: the priority-3 groups from the right, then pattern (2).
    const movedAt = new Map<string, number>();
    for (let w = icons - 1; w > 0; w--) {
      l = layoutToolbar(groups, w, M);
      if (l.step > 3) break;
      for (const g of groups) if (!movedAt.has(g.id) && g.items.every((i) => l.overflow.has(i.id))) movedAt.set(g.id, w);
    }
    const order = [...movedAt.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
    expect(order.slice(0, 2).sort()).toEqual(["code", "sheet"]);
    expect(order.slice(2)).toEqual(["reference", "body", "pattern"]);
  });

  it("never moves a group holding a priority-1 tool in step 3", () => {
    const groups = partStudio();
    for (let w = 1600; w >= 300; w -= 10) {
      const l = layoutToolbar(groups, w, M);
      if (l.step !== 3) continue;
      for (const id of [...P1, "sweep", "loft", "thicken", "shell", "draft", "thread"]) expect(l.overflow.has(id)).toBe(false);
    }
  });

  it("keeps every priority-1 tool visible in the 1024 px budget", () => {
    // 1024 minus the 16 px row padding and a 160 px Find tool field.
    const l = layoutToolbar(partStudio(), 1024 - 16 - 160, M);
    expect(l.step).toBeLessThanOrEqual(3);
    for (const id of P1) expect(l.overflow.has(id)).toBe(false);
    expect(l.compact.has("sketch")).toBe(false);
    expect(l.fits).toBe(true);
  });

  it("step 4 then moves single low-priority tools, least important and rightmost first", () => {
    const groups = partStudio();
    const allMovableGroups = new Set(["pattern", "mirror", "boolean", "split", "transform", "plane", "sheetmetal", "code"]);
    const allCompact = new Set(groups.flatMap((g) => g.items.filter((i) => !i.keepLabel).map((i) => i.id)));
    const afterGroups = rowWidth(groups, allCompact, allMovableGroups, M);
    let l = layoutToolbar(groups, afterGroups - 1, M);
    expect(l.step).toBe(4);
    expect(l.overflow.has("thread")).toBe(true); // the only priority-4 tool left
    l = layoutToolbar(groups, l.width - 1, M);
    // Priority 3 next, rightmost group first: draft (detail) before loft and thicken (create).
    expect(l.overflow.has("draft")).toBe(true);
    expect(l.overflow.has("thicken")).toBe(false);
  });

  it("steps 5 and 6 keep the row inside any width down to the More button", () => {
    const groups = partStudio();
    for (let w = 400; w >= M.more; w -= 7) {
      const l = layoutToolbar(groups, w, M);
      expect(l.fits).toBe(true);
      expect(l.width).toBeLessThanOrEqual(w + 0.5);
    }
    const tiny = layoutToolbar(groups, M.more, M);
    expect(tiny.step).toBe(6);
    expect(tiny.overflow.size).toBe(groups.flatMap((g) => g.items).length);
  });

  it("drops kept labels before moving priority-1 tools", () => {
    const groups = [group("a", 1, [tool("sketch", 1, 74, { keepLabel: true }), tool("extrude", 1, 98)])];
    const l = layoutToolbar(groups, 32 + 2 + 32, M);
    expect(l.step).toBe(5);
    expect(l.overflow.size).toBe(0);
    expect(ids(l.compact)).toEqual(["extrude", "sketch"]);
  });

  it("is monotonic: a narrower row never shows more", () => {
    const groups = partStudio();
    let prev = layoutToolbar(groups, 2400, M);
    for (let w = 2399; w >= 0; w -= 3) {
      const l = layoutToolbar(groups, w, M);
      for (const id of prev.overflow) expect(l.overflow.has(id)).toBe(true);
      for (const id of prev.compact) expect(l.compact.has(id) || l.overflow.has(id)).toBe(true);
      expect(l.step).toBeGreaterThanOrEqual(prev.step);
      prev = l;
    }
  });

  it("never drops a label it cannot replace with an icon", () => {
    const groups = [group("a", 2, [tool("textonly", 2, 70, { compact: 70 }), tool("icon", 2, 70)])];
    const l = layoutToolbar(groups, 120, M);
    expect(l.compact.has("textonly")).toBe(false);
    expect(l.compact.has("icon")).toBe(true);
  });

  it("never moves an item that has no menu form, nor its group", () => {
    const groups = [
      group("a", 1, [tool("sketch", 1, 74)]),
      group("b", 3, [tool("search", 3, 160, { compact: 160, movable: false }), tool("other", 3, 60)]),
      group("c", 4, [tool("c1", 4, 60)]),
    ];
    for (let w = 400; w >= 0; w -= 5) expect(layoutToolbar(groups, w, M).overflow.has("search")).toBe(false);
    expect(layoutToolbar(groups, 280, M).overflow.has("c1")).toBe(true);
  });
});

// ------------------------------------------------------------ menu forms

const noop = () => {};

describe("split buttons", () => {
  const extrude = (extra: Partial<Omit<ToolbarItem, "disabled" | "disabledReason">> & DisabledProps = {}): ToolbarItem => ({
    id: "extrude",
    label: "Extrude",
    kind: "split",
    onClick: noop,
    items: [{ id: "extrude-cut", label: "Extrude cut", onSelect: noop }],
    ...extra,
  });

  it("lists the item's own action first when the family does not include it", () => {
    expect(splitMenuItems(extrude()).map((m) => ("label" in m ? m.label : m.kind))).toEqual(["Extrude", "Extrude cut"]);
    const listed = extrude({ items: [{ id: "cut", label: "Extrude cut", onSelect: noop }, { id: "extrude", label: "Extrude", onSelect: noop }] });
    expect(splitMenuItems(listed).map((m) => ("label" in m ? m.label : m.kind))).toEqual(["Extrude cut", "Extrude"]);
  });

  it("shows the remembered member, falling back to the default", () => {
    expect(splitCurrent(extrude(), "extrude-cut").label).toBe("Extrude cut");
    expect(splitCurrent(extrude(), "gone").label).toBe("Extrude");
    expect(splitCurrent(extrude(), null).label).toBe("Extrude");
    expect(splitCurrent(extrude({ remember: false }), "extrude-cut").label).toBe("Extrude");
  });

  it("records the member a choice ran, then runs it", () => {
    const run = vi.fn();
    const remember = vi.fn();
    const item = extrude({ items: [{ id: "extrude-cut", label: "Extrude cut", onSelect: run }] });
    const cut = splitMenuItems(item, remember).find((m) => "label" in m && m.label === "Extrude cut");
    (cut as { onSelect: () => void }).onSelect();
    expect(remember).toHaveBeenCalledWith("extrude", "extrude-cut");
    expect(run).toHaveBeenCalledOnce();
    // Members without an id are remembered by label.
    const byLabel = splitMenuItems(extrude({ items: [{ label: "Extrude cut", onSelect: noop }] }), remember);
    (byLabel[1] as { onSelect: () => void }).onSelect();
    expect(remember).toHaveBeenLastCalledWith("extrude", "Extrude cut");
  });
});

describe("overflowMenuItems", () => {
  const groups: ToolbarGroup[] = [
    { id: "create", label: "Create", items: [{ id: "extrude", label: "Extrude", priority: 1, onClick: noop }] },
    {
      id: "pattern",
      label: "Pattern",
      items: [
        { id: "linear", label: "Linear pattern", kind: "split", onClick: noop, items: [{ id: "circular", label: "Circular pattern", onSelect: noop }] },
        { id: "mirror", label: "Mirror", onClick: noop, shortcut: "Shift+M" },
      ],
    },
    {
      id: "body",
      label: "Body",
      items: [
        { id: "boolean", label: "Boolean", kind: "menu", items: [{ label: "Union", onSelect: noop }] },
        { id: "xray", label: "Section view", pressed: true, onClick: noop },
        { id: "search", label: "Find tool", kind: "custom", render: () => null },
      ],
    },
  ];

  it("builds one labelled section per group in toolbar order", () => {
    const menu = overflowMenuItems(groups, new Set(["linear", "mirror", "boolean", "xray", "search"]));
    expect(menu.map((m) => `${m.kind ?? "item"}:${"label" in m ? m.label : ""}`)).toEqual([
      "label:Pattern",
      "item:Linear pattern",
      "item:Circular pattern",
      "item:Mirror",
      "separator:",
      "label:Body",
      "submenu:Boolean",
      "checkbox:Section view",
    ]);
  });

  it("skips groups with nothing moved and keeps shortcuts and states", () => {
    const menu = overflowMenuItems(groups, new Set(["mirror"]));
    expect(menu).toHaveLength(2);
    expect(menu[1]).toMatchObject({ label: "Mirror", shortcut: "Shift+M" });
    expect(overflowMenuItems(groups, new Set())).toEqual([]);
  });

  it("gives custom items a menu form only through onClick or items", () => {
    expect(itemMenuForm({ id: "s", label: "Find tool", kind: "custom", render: () => null })).toEqual([]);
    expect(itemMenuForm({ id: "s", label: "Find tool", kind: "custom", onClick: noop, render: () => null })).toHaveLength(1);
  });

  it("disabled items keep their reason", () => {
    expect(itemMenuForm({ id: "h", label: "Hole", disabled: true, disabledReason: "Requires a Thrivima server", onClick: noop })[0]).toMatchObject({
      disabled: true,
      disabledReason: "Requires a Thrivima server",
    });
  });
});
