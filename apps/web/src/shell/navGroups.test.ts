import { describe, expect, it } from "vitest";
import { isImportedTab, moveWithinGroup, navGroups } from "./navGroups";

const t = (id: string, kind: "part_studio" | "assembly" | "drawing" | "bom" | "scad" | "cam" | "sim", extra: { library?: boolean; imported?: boolean } = {}) => ({ id, kind, ...extra });

describe("navGroups", () => {
  it("sorts mixed elements into fixed groups and keeps document order inside each", () => {
    const tabs = [t("d1", "drawing"), t("c1", "part_studio"), t("a1", "assembly"), t("c2", "part_studio"), t("s1", "scad"), t("b1", "bom"), t("m1", "cam"), t("sim1", "sim")];
    const groups = navGroups(tabs);
    expect(groups.map((g) => g.id)).toEqual(["components", "assemblies", "simulations", "drawings", "boms", "code", "manufacture"]);
    expect(groups[0].items.map((x) => x.id)).toEqual(["c1", "c2"]);
    expect(groups[2].items.map((x) => x.id)).toEqual(["sim1"]);
  });

  it("puts imports and standard parts last, folded, and hides empty groups", () => {
    const groups = navGroups([t("lib", "part_studio", { library: true }), t("imp", "part_studio", { imported: true }), t("c", "part_studio")]);
    expect(groups.map((g) => [g.id, g.folded])).toEqual([
      ["components", false],
      ["imported", true],
      ["library", true],
    ]);
  });

  it("a library part that also holds an import counts as a standard part", () => {
    expect(navGroups([t("x", "part_studio", { library: true, imported: true })])[0].id).toBe("library");
  });
});

describe("moveWithinGroup", () => {
  const tabs = [t("c1", "part_studio"), t("d1", "drawing"), t("c2", "part_studio"), t("c3", "part_studio")];
  it("swaps with the next element of the same group, skipping others", () => {
    expect(moveWithinGroup(tabs, "c1", 1)).toBe(2);
    expect(moveWithinGroup(tabs, "c2", -1)).toBe(0);
  });
  it("stops at the group's edge", () => {
    expect(moveWithinGroup(tabs, "c1", -1)).toBeNull();
    expect(moveWithinGroup(tabs, "c3", 1)).toBeNull();
    expect(moveWithinGroup(tabs, "d1", 1)).toBeNull();
  });
});

describe("isImportedTab", () => {
  it("is a Component with an import feature", () => {
    expect(isImportedTab({ kind: { type: "part_studio", features: { f1: { kind: "import" } } } as never })).toBe(true);
    expect(isImportedTab({ kind: { type: "part_studio", features: { f1: { kind: "extrude" } } } as never })).toBe(false);
    expect(isImportedTab({ kind: { type: "assembly" } })).toBe(false);
  });
});
