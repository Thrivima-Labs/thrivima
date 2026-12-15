import { describe, expect, it } from "vitest";
import type { Tab } from "../doc/types";
import { copyName, defaultTabName, duplicateTab, emptyTabKind, moveOrderKey, neighbourTab, newTab, newTabId, uniqueName } from "./tabs";

// Stands in for gc-core's fractional keys: any key strictly between its neighbours will do.
const between = (a: string | null, b: string | null) => `${a ?? ""}<${b ?? ""}`;

const tab = (id: string, name: string, order: string, kind: Tab["kind"] = emptyTabKind("part_studio")): Tab => ({ id, name, order, kind });

describe("newTabId", () => {
  it("differs for two tabs made in the same millisecond", () => {
    const seq = [0.1, 0.9];
    const rand = () => seq.shift() ?? 0;
    expect(newTabId("scad", 1000, rand)).not.toBe(newTabId("scad", 1000, rand));
  });
  it("starts with a short kind prefix", () => {
    expect(newTabId("part_studio", 0, () => 0)).toMatch(/^ps/);
    expect(newTabId("drawing", 0, () => 0)).toMatch(/^drawing/);
  });
});

describe("names", () => {
  it("numbers new tabs after the tabs of their kind", () => {
    const tabs = [tab("a", "Component 1", "a"), tab("b", "main.scad", "b", emptyTabKind("scad"))];
    expect(defaultTabName("part_studio", tabs)).toBe("Component 2");
    expect(defaultTabName("scad", tabs)).toBe("model2.scad");
    expect(defaultTabName("bom", tabs)).toBe("BOM 1");
  });
  it("never repeats a name that is taken", () => {
    const tabs = [tab("a", "Component 2", "a")];
    expect(defaultTabName("part_studio", tabs)).toBe("Component 2 2");
    expect(uniqueName("model2.scad", ["model2.scad"], ".scad")).toBe("model2 2.scad");
  });
  it("names copies after the original and keeps a file's extension", () => {
    expect(copyName("Bracket", ["Bracket"])).toBe("Bracket copy");
    expect(copyName("Bracket", ["Bracket", "Bracket copy"])).toBe("Bracket copy 2");
    expect(copyName("enclosure.scad", ["enclosure.scad"])).toBe("enclosure copy.scad");
  });
});

describe("new and duplicated tabs", () => {
  const tabs = [tab("a", "Component 1", "a"), tab("b", "Drawing 1", "b", emptyTabKind("drawing"))];
  it("adds a tab after the last one", () => {
    const t = newTab("scad", tabs, between);
    expect(t.order).toBe("b<");
    expect(t.kind).toEqual({ type: "scad", source: "// OpenSCAD\n" });
  });
  it("puts a copy right after its original, with its own copy of the content", () => {
    const src = tab("a", "Component 1", "a", { type: "part_studio", variables: { w: "10 mm" }, features: {} });
    const copy = duplicateTab(src, [src, tabs[1]], between);
    expect(copy.order).toBe("a<b");
    expect(copy.name).toBe("Component 1 copy");
    expect(copy.id).not.toBe(src.id);
    expect(copy.kind).toEqual(src.kind);
    expect(copy.kind).not.toBe(src.kind);
  });
});

describe("moveOrderKey", () => {
  const tabs = [tab("a", "A", "a"), tab("b", "B", "b"), tab("c", "C", "c"), tab("d", "D", "d")];
  it("returns null when the tab would not move", () => {
    expect(moveOrderKey(tabs, "b", 1, between)).toBeNull();
    expect(moveOrderKey(tabs, "x", 0, between)).toBeNull();
  });
  it("orders a tab between its new neighbours", () => {
    expect(moveOrderKey(tabs, "a", 2, between)).toBe("c<d"); // b c [a] d
    expect(moveOrderKey(tabs, "d", 0, between)).toBe("<a"); // [d] a b c
    expect(moveOrderKey(tabs, "b", 3, between)).toBe("d<"); // a c d [b]
    expect(moveOrderKey(tabs, "c", 1, between)).toBe("a<b"); // a [c] b d
  });
  it("clamps an index past either end", () => {
    expect(moveOrderKey(tabs, "b", 99, between)).toBe("d<");
    expect(moveOrderKey(tabs, "c", -3, between)).toBe("<a");
  });
});

describe("neighbourTab", () => {
  const tabs = [{ id: "a" }, { id: "b" }, { id: "c" }];
  it("prefers the tab to the right, then the one to the left", () => {
    expect(neighbourTab(tabs, "b")?.id).toBe("c");
    expect(neighbourTab(tabs, "c")?.id).toBe("b");
    expect(neighbourTab([{ id: "a" }], "a")).toBeNull();
  });
});
