import { describe, expect, it } from "vitest";
import type { ParamValue } from "../doc/types";
import type { Draft } from "./draft";
import { boxesMeet, meshBox, regionsReachBodies, suggestedOperation, sweepRange, sweptBox, withPickDefaults } from "./draftDefaults";
import { PRINCIPAL_PLANES, type Region } from "./sketch/sketchModel";

const planes: Record<string, string> = { onTop: "plane:top", onFace: "face:ex.end" };
const planeOf = (id: string) => planes[id] ?? null;
const draft = (params: Record<string, ParamValue>, isNew = true): Draft => ({ id: "d", kind: "extrude", isNew, name: "Extrude 2", baseName: "Extrude 2", order: "Z", params });
const profiles = (...v: string[]): ParamValue => ({ t: "refs", v });
const operation = (v: string): ParamValue => ({ t: "choice", v });

describe("extrude defaults", () => {
  it("adds when the profile is on a part's face", () => {
    expect(suggestedOperation({ profiles: profiles("region:onFace:r1") }, planeOf)).toBe("add");
    expect(suggestedOperation({ profiles: profiles("face:ex.end") }, planeOf)).toBe("add");
    expect(suggestedOperation({ profiles: profiles("region:onTop:r1") }, planeOf)).toBe("new");
    expect(suggestedOperation({}, planeOf)).toBe("new");
  });
  it("follows the first pick until the user chooses", () => {
    const a = draft({ operation: operation("new"), profiles: profiles() });
    const b = withPickDefaults(a, draft({ operation: operation("new"), profiles: profiles("region:onFace:r1") }), planeOf);
    expect(b.params.operation).toEqual(operation("add"));
    // Picks removed: back to New.
    const c = withPickDefaults(b, draft({ ...b.params, profiles: profiles() }), planeOf);
    expect(c.params.operation).toEqual(operation("new"));
    // The user chose Remove: picks no longer change it.
    const d = withPickDefaults(b, draft({ ...b.params, operation: operation("remove") }), planeOf);
    const e = withPickDefaults(d, draft({ ...d.params, profiles: profiles("region:onFace:r2") }), planeOf);
    expect(e.params.operation).toEqual(operation("remove"));
  });
  it("leaves Extrude cut and edits alone", () => {
    const cut = draft({ operation: operation("remove"), end: operation("through_all"), profiles: profiles("region:onFace:r1") });
    expect(withPickDefaults(null, cut, planeOf).params.operation).toEqual(operation("remove"));
    const fresh = draft({ operation: operation("new"), profiles: profiles("region:onFace:r1") });
    expect(withPickDefaults(null, fresh, planeOf).params.operation).toEqual(operation("add"));
    const edit = draft({ operation: operation("new"), profiles: profiles("region:onFace:r1") }, false);
    expect(withPickDefaults(null, edit, planeOf).params.operation).toEqual(operation("new"));
  });

  it("removes when a face sketch goes into its own part", () => {
    const into = { profiles: profiles("region:onFace:r1"), flip: { t: "bool", v: true } as ParamValue, end: operation("blind") };
    expect(suggestedOperation(into, planeOf)).toBe("remove");
    expect(suggestedOperation({ ...into, end: operation("symmetric") }, planeOf)).toBe("add");
    expect(suggestedOperation({ ...into, profiles: profiles("face:ex.end") }, planeOf)).toBe("remove");
    // Flipping follows while the user has not chosen; once they have, it stays theirs.
    const a = withPickDefaults(null, draft({ operation: operation("new"), profiles: profiles("region:onFace:r1"), end: operation("blind") }), planeOf);
    expect(a.params.operation).toEqual(operation("add"));
    const b = withPickDefaults(a, draft({ ...a.params, flip: { t: "bool", v: true } }), planeOf);
    expect(b.params.operation).toEqual(operation("remove"));
  });
});

describe("a part the profile reaches (usability run: no silent Part 2)", () => {
  const square = (x0: number, y0: number, s: number): Pick<Region, "outer"> => ({
    outer: { segs: [[x0, y0, x0 + s, y0], [x0 + s, y0, x0 + s, y0 + s], [x0 + s, y0 + s, x0, y0 + s], [x0, y0 + s, x0, y0]].map(([a, b, c, d], i) => ({ type: "line" as const, a: [a, b] as [number, number], b: [c, d] as [number, number], entity: `l${i}` })) },
  });
  // A 60 x 40 x 10 plate on Top.
  const plate = { positions: new Float32Array([0, 0, 0, 60, 0, 0, 60, 40, 10, 0, 40, 10]) };
  const regions: Record<string, Pick<Region, "outer">> = { "region:s:in": square(10, 10, 10), "region:s:out": square(80, 0, 10) };
  const reaches = regionsReachBodies((ref) => (regions[ref] ? { region: regions[ref], frame: PRINCIPAL_PLANES["plane:top"] } : null), [plate], () => 10);

  it("adds where a part is reached, and makes a new part clear of it", () => {
    expect(suggestedOperation({ profiles: profiles("region:s:in") }, () => "plane:top", reaches)).toBe("add");
    expect(suggestedOperation({ profiles: profiles("region:s:out") }, () => "plane:top", reaches)).toBe("new");
    expect(withPickDefaults(null, draft({ operation: operation("new"), profiles: profiles("region:s:in") }), () => "plane:top", reaches).params.operation).toEqual(operation("add"));
  });
  it("sweeps as the end type says", () => {
    expect(sweepRange({ end: operation("blind") }, 5)).toEqual([0, 5]);
    expect(sweepRange({ end: operation("blind"), flip: { t: "bool", v: true } }, 5)).toEqual([-5, 0]);
    expect(sweepRange({ end: operation("symmetric") }, 8)).toEqual([-4, 4]);
    expect(sweepRange({ end: operation("through_all") }, null)[1]).toBeGreaterThan(1e5);
    // A sketch 20 below the plate reaches it only when the sweep is long enough.
    const below = { ...PRINCIPAL_PLANES["plane:top"], origin: [0, 0, -20] as [number, number, number] };
    const box = meshBox(plate.positions)!;
    expect(boxesMeet(sweptBox(square(10, 10, 10), below, 0, 10)!, box)).toBe(false);
    expect(boxesMeet(sweptBox(square(10, 10, 10), below, 0, 20)!, box)).toBe(true);
  });
  it("needs a part on screen", () => {
    const none = regionsReachBodies(() => ({ region: square(0, 0, 10), frame: PRINCIPAL_PLANES["plane:top"] }), [], () => 10);
    expect(none({ profiles: profiles("region:s:in") })).toBe(false);
  });
});
