import { describe, expect, it } from "vitest";
import { numbered } from "./RefField";

describe("numbered", () => {
  it("numbers only the labels that repeat, in order", () => {
    const out = numbered([{ label: "Edge of Extrude 1" }, { label: "Top face" }, { label: "Edge of Extrude 1" }]);
    expect(out.map((o) => o.label)).toEqual(["Edge of Extrude 1 (1 of 2)", "Top face", "Edge of Extrude 1 (2 of 2)"]);
  });
  it("keeps the other fields", () => {
    expect(numbered([{ label: "a", ref: "x" }, { label: "a", ref: "y" }]).map((o) => o.ref)).toEqual(["x", "y"]);
  });
});
