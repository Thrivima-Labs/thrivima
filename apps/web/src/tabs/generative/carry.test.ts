import { describe, expect, it } from "vitest";
import { carrySetup, type CarryFace } from "./carry";

const FACES: CarryFace[] = [
  { ref: "face:base", type: "plane", area: 2400, normal: [0, 0, -1] },
  { ref: "face:top", type: "plane", area: 360, normal: [0, 0, 1] },
  { ref: "face:hole", type: "cylinder", area: 90 },
];
const setup = (loads: Record<string, unknown>[], fixtures = ["face:base"]) => carrySetup({ has_setup: true, material: "petg", target_sf: 3, fixtures, loads }, FACES);

describe("carrying an analysis into a study", () => {
  it("keeps every load at its own size and direction, the material and the target", () => {
    const c = setup([
      { name: "Shelf", type: "force", faces: ["face:top"], force_n: 50, direction: "-y" },
      { name: "Clamp", faces: ["face:top"], force_n: 20 },
      { name: "Air", type: "pressure", faces: ["face:top"], mpa: 0.1 },
    ])!;
    expect(c.loads.map((l) => l.force_n)).toEqual([[0, -50, 0], [0, 0, -20], [0, 0, -36]]);
    expect(c).toMatchObject({ fixtures: ["face:base"], material: "PETG", target: 3, left: [] });
    expect(c.words[0]).toBe("Shelf: 50 N along (0, -1, 0)");
  });
  it("says what it leaves out", () => {
    const c = setup([
      { name: "Shelf", type: "force", faces: ["face:top"], force_n: 50, direction: [0, 0, -2] },
      { name: "Own weight", type: "gravity" },
      { name: "Pin", type: "force", faces: ["face:hole"], force_n: 5 },
      { name: "Old", type: "force", faces: ["face:gone"], force_n: 5, direction: "-z" },
    ])!;
    expect(c.loads).toHaveLength(1);
    expect(c.loads[0].force_n).toEqual([0, 0, -50]);
    expect(c.left.join("\n")).toMatch(/Own weight.*\nPin.*curved.*\nOld.*renamed/);
  });
  it("carries nothing rather than half a set-up", () => {
    expect(setup([{ name: "Own weight", type: "gravity" }])).toBeNull();
    expect(setup([{ faces: ["face:top"], force_n: 5 }], ["face:gone"])).toBeNull();
    expect(carrySetup({ has_setup: false, fixtures: [] }, FACES)).toBeNull();
  });
});
