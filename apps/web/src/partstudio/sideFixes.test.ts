import { describe, expect, it } from "vitest";
import { sideFixes } from "./sideFixes";

describe("sideFixes", () => {
  const both = { status: "warning", message: "both sides", data: { suggest: ["flip", "symmetric"] } };
  it("offers Flip side and Make symmetric for a cut with material on both sides", () => {
    const set: [string, unknown][] = [];
    const fixes = sideFixes(both, { flip: { t: "bool", v: false }, end: { t: "choice", v: "blind" } }, (k, v) => set.push([k, v]));
    expect(fixes.map((f) => f.label)).toEqual(["Flip side", "Make symmetric"]);
    fixes.forEach((f) => f.run());
    expect(set).toEqual([["flip", { t: "bool", v: true }], ["end", { t: "choice", v: "symmetric" }]]);
  });
  it("nothing for an ok status, and no Symmetric when it already is", () => {
    expect(sideFixes({ status: "ok" }, {}, () => {})).toEqual([]);
    expect(sideFixes(both, { end: { t: "choice", v: "symmetric" } }, () => {}).map((f) => f.label)).toEqual(["Flip side"]);
  });
  it("Make symmetric keeps Through all, on both sides", () => {
    const set: [string, unknown][] = [];
    const fixes = sideFixes(both, { end: { t: "choice", v: "through_all" } }, (k, v) => set.push([k, v]));
    fixes.find((f) => f.label === "Make symmetric")!.run();
    expect(set).toEqual([["end", { t: "choice", v: "through_all_both" }]]);
    expect(sideFixes(both, { end: { t: "choice", v: "through_all_both" } }, () => {}).map((f) => f.label)).toEqual(["Flip side"]);
  });
});
