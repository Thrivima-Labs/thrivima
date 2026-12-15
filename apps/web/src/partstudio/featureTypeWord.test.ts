import { describe, expect, it } from "vitest";
import type { Feature } from "../doc/types";
import { featureTypeWord, nameSaysType } from "./featureType";

const f = (kind: string, name: string, params: Feature["params"] = {}): Feature => ({ id: "f1", name, order: "a", kind, params, suppressed: false });

describe("the tree's type word", () => {
  it("names what the feature does, refined by its operation", () => {
    expect(featureTypeWord(f("hole", "Hole 1"), { label: "Hole" })).toBe("Hole");
    expect(featureTypeWord(f("extrude", "Extrude 3", { operation: { t: "choice", v: "remove" } }), { label: "Extrude" })).toBe("Extrude cut");
    expect(featureTypeWord(f("boolean", "Boolean 1", { operation: { t: "choice", v: "subtract" } }), { label: "Boolean" })).toBe("Subtract");
    expect(featureTypeWord(f("mate", "Mate 1", { type: { t: "choice", v: "pin_slot" } }), { label: "Mate" })).toBe("Pin slot mate");
    expect(featureTypeWord(f("linear_pattern", "Holes row"), undefined)).toBe("linear pattern");
  });

  it("stays out of the way when the name already says it", () => {
    expect(nameSaysType("Hole 3", "Hole")).toBe(true);
    expect(nameSaysType("Extrude 3", "Extrude cut")).toBe(true);
    expect(nameSaysType("Linear pattern 1", "Linear pattern")).toBe(true);
    expect(nameSaysType("Mounting holes", "Hole")).toBe(false);
    expect(nameSaysType("Mate 1", "Revolute mate")).toBe(false);
    // A word that merely starts the same is not the type: "Holes for M3" is a name.
    expect(nameSaysType("Holes for M3", "Hole")).toBe(false);
  });
});
