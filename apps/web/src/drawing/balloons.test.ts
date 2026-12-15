import { describe, expect, it } from "vitest";
import { assemblyPartOf, balloonNumber, type AsmInstanceLite } from "./balloons";
import type { Sheet } from "./model";

const tabs: Record<string, Record<string, AsmInstanceLite>> = {
  asm: {
    i1: { id: "i1", name: "Plate", kind: "part", source: { tab: "ps", part: "b1" } },
    i2: { id: "i2", name: "Bolt <2>", kind: "part", source: { tab: "lib", part: "b9", configuration: "M6x20" } },
    s1: { id: "s1", name: "Arm", kind: "assembly", source: { tab: "sub" } },
  },
  sub: { c1: { id: "c1", name: "Link", kind: "part", source: { tab: "ps", part: "b2" } } },
};

describe("balloons on assembly views", () => {
  it("an edge's instance path leads to the part's BOM key", () => {
    const of = (t: string) => tabs[t];
    expect(assemblyPartOf(of, "asm", { edge: "i1/ex.side.l1" })).toEqual({ key: "ps:b1", name: "Plate", instance: "i1" });
    expect(assemblyPartOf(of, "asm", { edge: "i2/ex.end" })?.key).toBe("lib:b9@M6x20");
    expect(assemblyPartOf(of, "asm", { edge: "i2/ex.end" })?.name).toBe("Bolt");
    expect(assemblyPartOf(of, "asm", { face: "s1/c1/ex.end" })).toEqual({ key: "ps:b2", name: "Link", instance: "s1/c1" });
    expect(assemblyPartOf(of, "asm", { edge: "gone/e" })).toBeNull();
    expect(assemblyPartOf(of, "asm", { vertex: "v3" })).toBeNull();
  });
  it("the BOM numbers it like a Component's part", () => {
    const sheet = { id: "s", name: "S", size: "a3", views: [], annotations: [] } as Sheet;
    const bom = { lines: [{ key: "ps:b1", item: "3", kind: "part" }, { key: "lib:b9@M6x20", item: "7", kind: "part" }] };
    expect(balloonNumber("lib:b9@M6x20", bom, sheet, () => null)).toEqual({ item: "7", from: "bom" });
  });
});
