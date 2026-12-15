import { describe, expect, it } from "vitest";
import { cutCsv, cutRows, cutText, stockTotals } from "./cutList";

const m = (length: number, angles: [number, number], label = "2020 extrusion") => ({ feature: "fm", profile: "2020", label, length, angles });

describe("cut list", () => {
  it("groups members by profile, length and end cuts, longest first", () => {
    const rows = cutRows("Frame", { a: m(320, [45, 45]), b: m(220, [45, 45]), c: m(320.01, [45, 45]), d: m(220, [45, 45]), e: m(185, [0, 0], "Square tube") }, (id) => id.toUpperCase());
    expect(rows.map((r) => [r.profile, r.length, r.quantity, r.parts])).toEqual([
      ["2020 extrusion", 320, 2, ["A", "C"]],
      ["2020 extrusion", 220, 2, ["B", "D"]],
      ["Square tube", 185, 1, ["E"]],
    ]);
    expect(stockTotals(rows)).toEqual([{ profile: "2020 extrusion", length: 1080 }, { profile: "Square tube", length: 185 }]);
  });
  it("says the cuts in words", () => {
    expect(cutText([45, 45])).toBe("45° / 45°");
    expect(cutText([0, 0])).toBe("Square");
    expect(cutText([0, 45])).toBe("Square / 45°");
    expect(cutCsv(cutRows("F", { a: m(100, [0, 0]) }, () => "Rail, top")).split("\n")[1]).toBe('2020 extrusion,100,Square,1,"Rail, top"');
  });
});
