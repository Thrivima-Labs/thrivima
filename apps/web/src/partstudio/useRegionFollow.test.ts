import { describe, expect, it } from "vitest";
import { planRegionFollow } from "./useRegionFollow";

const extrude = (id: string, refs: string[]) => ({ id, name: `Extrude ${id}`, kind: "extrude", params: { profiles: { t: "refs", v: refs } } });

describe("planRegionFollow", () => {
  const regions = (sk: string) => (sk === "s1" ? ["a2+l2+l3+l4", "a1+l3+l4+l5+l6+l7"] : null);

  it("rewrites a renamed region ref as one set_param op", () => {
    const p = planRegionFollow("t", [extrude("e1", ["region:s1:a2+l2+l3+l4+l9"])], regions);
    expect(p.ops).toEqual([{ op: "set_param", tab: "t", feature: "e1", key: "profiles", value: { t: "refs", v: ["region:s1:a2+l2+l3+l4"] } }]);
    expect(p.lost).toEqual([]);
  });

  it("an ambiguous ref is reported only when the rebuild failed on a region", () => {
    const f = extrude("e1", ["region:s1:zz"]);
    expect(planRegionFollow("t", [f], regions).lost).toEqual([]);
    const failed = planRegionFollow("t", [f], regions, () => ({ status: "error", message: "region `zz` no longer exists — reselect it" }));
    expect(failed.lost.map((l) => l.refs)).toEqual([["region:s1:zz"]]);
    expect(failed.ops).toEqual([]);
  });

  it("leaves features alone until they have been rebuilt", () => {
    expect(planRegionFollow("t", [extrude("e1", ["region:s1:a2+l2+l3+l4+l9"])], regions, () => undefined).ops).toEqual([]);
  });
});
