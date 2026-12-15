import { describe, expect, it } from "vitest";
import { closestRegionId, followRegionRefs } from "./regionMatch";

describe("closestRegionId", () => {
  const ids = ["a2+l2+l3+l4", "a1+l3+l4+l5+l6+l7", "a1+l3+l4+l5+l8"];
  it("exact, then a clear best match", () => {
    expect(closestRegionId(ids, "a2+l2+l3+l4")).toBe("a2+l2+l3+l4");
    expect(closestRegionId(ids, "a2+l2+l3+l4+l9")).toBe("a2+l2+l3+l4");
  });
  it("a tie or a poor match is nothing", () => {
    expect(closestRegionId(["a2+l2+l3+l4", "a1+l3+l4+l5"], "a1+l2+l3+l4")).toBeNull();
    expect(closestRegionId(ids, "c1")).toBeNull();
  });
});

describe("followRegionRefs", () => {
  it("rewrites what it can and lists what it cannot", () => {
    const r = followRegionRefs(["region:s1:a2+l2+l3+l4+l9", "region:s1:c9", "face:x.end", "region:s2:q"], (s) => (s === "s1" ? ["a2+l2+l3+l4"] : null));
    expect(r.refs).toEqual(["region:s1:a2+l2+l3+l4", "region:s1:c9", "face:x.end", "region:s2:q"]);
    expect(r.changed).toBe(true);
    expect(r.lost).toEqual(["region:s1:c9"]);
  });
});
