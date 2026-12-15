import { describe, expect, it } from "vitest";
import { derivedSummary, latestVersion } from "./derived";

describe("Derived", () => {
  it("finds the newest version", () => {
    expect(latestVersion([{ id: "a", name: "V1", created_at: 1 }, { id: "b", name: "V2", created_at: 5 }, { id: "c", name: "V0", created_at: 0 }])?.id).toBe("b");
    expect(latestVersion([])).toBeNull();
  });
  it("says what it brings", () => {
    const d = { source: "Motor (NEMA17-40)", parts: [{ id: "a", name: "A" }, { id: "b", name: "B" }], sketches: [{ id: "s", name: "Sketch 1" }] };
    expect(derivedSummary(d, [], [])).toBe("Brings 2 parts from Motor (NEMA17-40). They follow it: every change there rebuilds them here.");
    expect(derivedSummary(d, ["a"], ["s"])).toMatch(/^Brings 1 of 2 parts and 1 sketch from/);
    expect(derivedSummary(d, [], ["s"])).toMatch(/^Brings 1 sketch from/);
  });
});
