import { describe, expect, it } from "vitest";
import { frameCutList, planBars } from "./frames";
import { assembly, boxBody, doc, instance, studio } from "./testkit";

const member = (len: number, a: number, b: number, label = "2020 extrusion") => ({ feature: "f1", profile: "2020", label, length: len, angles: [a, b] as [number, number] });

describe("frame cut list", () => {
  const bodies = ["a", "b", "c", "d", "e", "f"].map((id) => boxBody(id, `Member ${id}`, 20, 20, 100));
  const s = studio("ps1", "Frame", bodies, {}, { a: member(400, 0, 0), b: member(400, 0, 0), c: member(400, 0, 0), d: member(300, 45, 45), e: member(300, 45, 45), f: { ...member(60, 0, 0, "End cap"), kind: "end_cap" } });

  it("groups identical members with their end angles and quantity, plates last", () => {
    const r = frameCutList(doc([s]));
    expect(r.rows.map((x) => [x.profile, x.length, x.end_cuts, x.quantity, x.kind])).toEqual([
      ["2020 extrusion", 400, "Square", 3, "member"],
      ["2020 extrusion", 300, "45° / 45°", 2, "member"],
      ["End cap", 60, "Plate", 1, "end_cap"],
    ]);
    expect(r.totals).toMatchObject({ members: 5, plates: 1 });
    expect(r.stock).toEqual([{ profile: "2020 extrusion", length_mm: 1800 }]);
    expect(r.csv.split("\n")[0]).toBe("Profile,Length (mm),End A (deg),End B (deg),End cuts,Qty,Material,Mass each (kg),Studio,Parts");
    expect(r.csv).toContain("2020 extrusion,300,45,45,45° / 45°,2,");
  });

  it("says the frame records no hardware, and counts the fasteners the assemblies place", () => {
    const hw = studio("ps2", "Hardware", [boxBody("h1", "Socket Head Screw ISO 4762 - M5 x 12", 5, 5, 12), boxBody("h2", "Hex Nut ISO 4032 - M5", 8, 8, 4)]);
    const a = assembly("a1", "Frame asm", [instance("i1", "Screw 1", "ps2", "h1"), instance("i2", "Screw 2", "ps2", "h1"), instance("i3", "Screw 3", "ps2", "h1"), instance("i4", "Nut", "ps2", "h2")]);
    const r = frameCutList(doc([s, hw], [a]));
    expect(r.hardware.recorded).toBe(false);
    expect(r.hardware.note).toMatch(/do not record hardware/);
    expect(r.assembly_hardware.map((h) => [h.item, h.quantity])).toEqual(expect.arrayContaining([["M5 × 12 socket head screw", 3]]));
    expect(r.assembly_hardware.find((h) => h.kind === "nut")!.quantity).toBe(1);
  });

  it("plans bars at a stock length with kerf, first fit decreasing", () => {
    // 400 + 300 + 300 is exactly 1000 mm, but the two cuts between them take 6 mm of kerf: it does not fit one bar.
    const k = planBars([400, 400, 400, 300, 300], 1000, 3);
    expect(k.unplaced).toEqual([]);
    expect(k.bars.map((b) => b.cuts)).toEqual([[400, 400], [400, 300], [300]]);
    expect(k.bars[0].used).toBe(803);
    expect(k.bars[0].waste).toBe(197);
    // Without kerf the five pieces fit two bars.
    expect(planBars([400, 400, 400, 300, 300], 1000, 0).bars.map((b) => b.cuts)).toEqual([[400, 400], [400, 300, 300]]);
    // A piece longer than the bar is reported, not dropped.
    expect(planBars([1200, 500], 1000, 3).unplaced).toEqual([1200]);
  });

  it("adds the bar plan and a mitre warning to the cut list", () => {
    const r = frameCutList(doc([s]), { stock_length: 1000, kerf: 3 });
    expect(r.bars).toHaveLength(1);
    expect(r.bars![0].bars).toHaveLength(3);
    expect(r.warnings.join(" ")).toMatch(/mitred ends/);
  });
});
