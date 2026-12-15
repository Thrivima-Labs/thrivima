import { describe, expect, it } from "vitest";
import { branchFromRoute } from "./ServerApp";

describe("the branch in a document route", () => {
  it("is decoded, so a branch with a slash opens itself, not idea%2Fcable-slot", () => {
    expect(branchFromRoute(encodeURIComponent("idea/cable-slot"))).toBe("idea/cable-slot");
    expect(branchFromRoute("eco-142")).toBe("eco-142");
  });
  it("defaults to main, and keeps a malformed escape as written", () => {
    expect(branchFromRoute(undefined)).toBe("main");
    expect(branchFromRoute("100%")).toBe("100%");
  });
});
