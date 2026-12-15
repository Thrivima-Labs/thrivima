import { describe, expect, it } from "vitest";
import type { ToolResult } from "./engine";
import { contourFlangeTool } from "./sheetMetal";

/** A fake tool runner: records each call and answers from `answers` (by tool name). */
function runner(answers: Record<string, (a: Record<string, unknown>) => ToolResult>) {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const run = async (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args });
    return answers[name]?.(args) ?? { ok: true };
  };
  return { calls, run };
}

const ok = {
  create_sketch: () => ({ ok: true, feature: { id: "sk1" } }),
  add_extrude: () => ({
    ok: true,
    feature: { id: "ex1" },
    faces: [
      { ref: "face:ex1.side.p_e2.thin", type: "plane", area_mm2: 900 },
      { ref: "face:ex1.side.p_e1", type: "plane", area_mm2: 40 },
      { ref: "face:ex1.side.p_e1.thin#2", type: "plane", area_mm2: 600 },
    ],
  }),
  add_convert_sheet_metal: () => ({ ok: true, feature: { id: "cv1" } }),
  sheet_metal_info: () => ({ ok: true, parts: [{ flat: { size_mm: [150, 50] }, bends: [{}, {}], checks: [] }] }),
};

describe("add_contour_flange", () => {
  it("sketches the chain, thin-extrudes every segment and converts it, fixed on the first segment's big face", async () => {
    const { calls, run } = runner(ok);
    const r = await contourFlangeTool(run).run({ plane: "plane:front", points: [[0, 40], [0, 0], [60, 0], [60, 40]], width: 50, symmetric: true, thickness: 2, bend_radius: 3, side: "mid" });
    expect(r.ok).toBe(true);
    expect(calls.map((c) => c.name)).toEqual(["create_sketch", "add_extrude", "add_convert_sheet_metal", "sheet_metal_info"]);
    expect(calls[1].args).toMatchObject({ thin: "midplane", thickness: 2, depth: 50, end: "symmetric", thin_curves: ["sline:sk1:p_e1", "sline:sk1:p_e2", "sline:sk1:p_e3"] });
    expect(calls[2].args).toMatchObject({ fixed_face: ["face:ex1.side.p_e1.thin#2"], thickness: 2, bend_radius: 3 });
    expect(r.summary).toMatch(/2 bends from a 3-segment profile/);
    expect(r.features).toEqual(["sk1", "ex1", "cv1"]);
  });

  it("takes back the sketch and extrude when the convert fails", async () => {
    const { calls, run } = runner({ ...ok, add_convert_sheet_metal: () => ({ ok: false, error: "no sharp edge" }) });
    const r = await contourFlangeTool(run).run({ plane: "plane:front", points: [[0, 0], [10, 0], [10, 10]], width: 5 });
    expect(r).toMatchObject({ ok: false });
    expect(r.error).toMatch(/Converting to sheet metal failed: no sharp edge/);
    expect(calls.at(-1)).toEqual({ name: "delete_feature", args: { features: ["ex1", "sk1"], confirmed: true } });
  });

  it("refuses a zero-length segment before changing anything", async () => {
    const { calls, run } = runner(ok);
    const r = await contourFlangeTool(run).run({ plane: "plane:top", points: [[0, 0], [0, 0], [5, 5]], width: 5 });
    expect(r.ok).toBe(false);
    expect(calls).toEqual([]);
  });
});
