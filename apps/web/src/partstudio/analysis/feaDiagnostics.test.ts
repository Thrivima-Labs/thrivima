import { describe, expect, it } from "vitest";
import { buildFeaBoundaryPlan } from "./feaDiagnostics";
import type { RegenBody } from "../regen";
import type { FeaEntry } from "@graphicad/ai-core/src/fea";

function makeBoxBody(): RegenBody {
  // Two opposing planar faces at z=10 (normal +Z) and z=0 (normal -Z), 20x20 mm each.
  const positions = new Float32Array([
    // Top face (z=10, normal +Z)
    0, 0, 10, 20, 0, 10, 20, 20, 10, 0, 20, 10,
    // Bottom face (z=0, normal -Z)
    0, 0, 0, 0, 20, 0, 20, 20, 0, 20, 0, 0,
  ]);
  const indices = new Uint32Array([
    0, 1, 2, 0, 2, 3,
    4, 5, 6, 4, 6, 7,
  ]);
  return {
    id: "b1",
    name: "Bracket",
    kind: "solid",
    positions,
    normals: new Float32Array(positions.length),
    indices,
    faces: [],
    faceInfo: [
      { ref: "face:b1.top", start: 0, count: 6, type: "plane", area: 400, origin: [10, 10, 10], normal: [0, 0, 1] },
      { ref: "face:b1.bot", start: 6, count: 6, type: "plane", area: 400, origin: [10, 10, 0], normal: [0, 0, -1] },
    ],
  };
}

describe("FEA boundary condition resolver & sanity checker", () => {
  it("resolves fixtures, force arrows, net force, and detects opposing-face single loads", () => {
    const setup: Record<string, FeaEntry> = {
      study: { kind: "study", material: "petg", part: "b1", print: { up: "+z" } },
      fx1: { kind: "fixture", name: "Base clamp", faces: ["face:b1.bot"] },
      ld1: { kind: "load", type: "force", name: "Clamp squeeze", faces: ["face:b1.top", "face:b1.bot"], force_n: 500 },
    };
    const plan = buildFeaBoundaryPlan(setup, [makeBoxBody()]);
    expect(plan.items).toHaveLength(2);
    expect(plan.items[0].kind).toBe("fixture");
    expect(plan.items[0].faces[0].centroid[0]).toBeCloseTo(10, 6);
    expect(plan.items[0].faces[0].centroid[1]).toBeCloseTo(10, 6);
    expect(plan.items[0].faces[0].centroid[2]).toBeCloseTo(0, 6);
    expect(plan.warnings.some((w) => w.code === "opposing_faces_single_load")).toBe(true);
  });

  it("flags overlapping loads on the same face and sums resultant force", () => {
    const setup: Record<string, FeaEntry> = {
      study: { kind: "study", material: "al6061", part: "b1" },
      fx1: { kind: "fixture", name: "Base", faces: ["face:b1.bot"] },
      ld1: { kind: "load", type: "force", name: "Load A", faces: ["face:b1.top"], force_n: 100, direction: "-z" },
      ld2: { kind: "load", type: "force", name: "Load B", faces: ["face:b1.top"], force_n: 50, direction: "-z" },
    };
    const plan = buildFeaBoundaryPlan(setup, [makeBoxBody()]);
    expect(plan.netForceN).toEqual([0, 0, -150]);
    expect(plan.netForceMagN).toBeCloseTo(150, 4);
    expect(plan.warnings.some((w) => w.code === "overlapping_loads")).toBe(true);
  });

  it("flags missing face refs when topology changed", () => {
    const setup: Record<string, FeaEntry> = {
      study: { kind: "study", material: "petg", part: "b1" },
      ld1: { kind: "load", type: "force", name: "Deleted face load", faces: ["face:b1.gone"], force_n: 20 },
    };
    const plan = buildFeaBoundaryPlan(setup, [makeBoxBody()]);
    expect(plan.warnings.some((w) => w.code === "missing_face")).toBe(true);
    // Not while the part is still being rebuilt.
    expect(buildFeaBoundaryPlan(setup, []).warnings).toEqual([]);
  });

  it("flags a load on a face that is held, but not on a support it can slide on", () => {
    const setup = (fix?: string[]): Record<string, FeaEntry> => ({
      study: { kind: "study", material: "petg", part: "b1" },
      fx1: { kind: "fixture", name: "Base", faces: ["face:b1.bot"], ...(fix ? { fix } : {}) },
      ld1: { kind: "load", type: "force", name: "Push", faces: ["face:b1.bot"], force_n: 20 },
    });
    const codes = (s: Record<string, FeaEntry>) => buildFeaBoundaryPlan(s, [makeBoxBody()]).warnings.map((w) => w.code);
    expect(codes(setup())).toContain("load_on_fixture");
    expect(codes(setup(["z"]))).not.toContain("load_on_fixture");
  });
});
