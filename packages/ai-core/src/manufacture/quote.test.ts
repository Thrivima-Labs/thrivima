import { describe, expect, it } from "vitest";
import { cutSpeed, densityOf, estimateCosts, familyOf } from "./quote";
import { manufactureTools } from "./tools";
import { assembly, boxBody, doc, instance, sheetBody, studio } from "./testkit";

const robot = () => {
  const s = studio(
    "ps1",
    "Chassis",
    [sheetBody("b1", "Side plate", 200, 100, 2, [{ x: 20, y: 20, r: 4 }, { x: 180, y: 20, r: 4 }], "aluminium_5052", 2), boxBody("blk", "Motor block", 60, 40, 30), boxBody("cap", "Cap", 30, 30, 20)],
    { blk: { name: "Motor block", material: "Aluminium 6061" }, cap: { name: "Cap", material: "PLA" } },
  );
  return doc([s], [assembly("a1", "Robot", [instance("i1", "Side plate 1", "ps1", "b1"), instance("i2", "Side plate 2", "ps1", "b1"), instance("i3", "Block", "ps1", "blk"), instance("i4", "Cap", "ps1", "cap")])]);
};

describe("cost estimate", () => {
  it("chooses a process per part: sheet → laser, aluminium solid → mill, PLA → FDM", () => {
    const r = estimateCosts(robot());
    const by = Object.fromEntries(r.rows.map((x) => [x.part, x]));
    expect(by["Side plate"].process).toBe("laser");
    expect(by["Motor block"].process).toBe("cnc_mill");
    expect(by["Cap"].process).toBe("fdm");
    expect(by["Side plate"].per_build).toBe(2);
    // Outline 600 mm + two ⌀8 holes; three pierces; two bends.
    expect(by["Side plate"].drivers.cut_length_mm).toBeGreaterThan(645);
    expect(by["Side plate"].drivers.cut_length_mm).toBeLessThan(652);
    expect(by["Side plate"].drivers).toMatchObject({ pierces: 3, bends: 2 });
    expect(r.skipped).toEqual([]);
  });

  it("setup and programming spread over the batch: unit cost falls with quantity", () => {
    const r = estimateCosts(robot(), { quantities: [1, 10, 100] });
    for (const row of r.rows) {
      const [a, b, c] = row.breaks.map((x) => x.unit);
      expect(a).toBeGreaterThan(b);
      expect(b).toBeGreaterThanOrEqual(c);
      expect(row.breaks[2].lead_days).toBeGreaterThanOrEqual(row.breaks[0].lead_days);
    }
    const mill = r.rows.find((x) => x.process === "cnc_mill")!;
    // One-off: an hour of CAM programming at the mill's rate is in the price.
    expect(mill.breaks[0].split.programming).toBe(80);
    expect(r.totals.map((t) => t.builds)).toEqual([1, 10, 100]);
    expect(r.totals[1].cost).toBeLessThan(r.totals[0].cost * 10);
  });

  it("rates, materials and processes can be overridden", () => {
    const base = estimateCosts(robot(), { quantities: [10] });
    const dear = estimateCosts(robot(), { quantities: [10], rates: { machine_per_h: { laser: 240 }, margin_pct: 20 } });
    const plate = (r: typeof base) => r.rows.find((x) => x.part === "Side plate")!.breaks[0].unit;
    expect(plate(dear)).toBeGreaterThan(plate(base));
    const wj = estimateCosts(robot(), { quantities: [10], processes: { "Side plate": "waterjet" } });
    expect(wj.rows.find((x) => x.part === "Side plate")!.process).toBe("waterjet");
    const ti = estimateCosts(robot(), { quantities: [10], materials: { "Motor block": "Titanium Ti-6Al-4V" } });
    const blk = (r: typeof base) => r.rows.find((x) => x.part === "Motor block")!;
    expect(blk(ti).family).toBe("titanium");
    expect(blk(ti).breaks[0].unit).toBeGreaterThan(blk(base).breaks[0].unit * 2);
  });

  it("thick plate is moved to a waterjet and says so", () => {
    const s = studio("ps1", "P", [sheetBody("p", "Base", 300, 300, 30, [], "steel")]);
    const r = estimateCosts(doc([s]));
    expect(r.rows[0].process).toBe("waterjet");
    expect(r.rows[0].notes.join(" ")).toMatch(/past laser's range/);
  });

  it("materials map to families, densities and sensible speeds", () => {
    expect(familyOf("Stainless steel 304")).toBe("stainless");
    expect(familyOf("aluminium_5052")).toBe("aluminium");
    expect(familyOf("Nylon PA12")).toBe("nylon");
    expect(densityOf("Aluminium 6061")).toBe(2.7);
    expect(cutSpeed("laser", "steel", 1)).toBeGreaterThan(cutSpeed("laser", "steel", 6));
    expect(cutSpeed("waterjet", "steel", 10)).toBeLessThan(cutSpeed("waterjet", "aluminium", 10));
  });

  it("estimate_cost as a tool", async () => {
    const t = manufactureTools({ load: async () => robot() }).find((x) => x.name === "estimate_cost")!;
    const r = (await t.run({ quantities: [1, 50] })) as Record<string, any>;
    expect(r.ok).toBe(true);
    expect(r.rows).toHaveLength(3);
    expect(r.summary).toMatch(/3 part\(s\) priced/);
    expect(r.rates.currency).toBe("USD");
  });
});
