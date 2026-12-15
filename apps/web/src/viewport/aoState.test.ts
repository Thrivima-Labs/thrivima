import { describe, expect, it } from "vitest";
import { AO_BLOCK_REASON, aoBlockFor } from "./aoState";

describe("ambient occlusion blocks (plan §3.7 B, mobile pass)", () => {
  const base = { lowTier: false, triangles: 1000, mode: "shaded-edges" as const };
  it("draws on a capable desktop", () => {
    expect(aoBlockFor(base, 3e6)).toBeNull();
  });
  it("holds back on phones, and says why", () => {
    expect(aoBlockFor({ ...base, phone: true }, 3e6)).toBe("phone");
    expect(AO_BLOCK_REASON.phone).toMatch(/phones/);
  });
  it("keeps the earlier reasons first", () => {
    expect(aoBlockFor({ ...base, mode: "wireframe", phone: true }, 3e6)).toBe("display");
    expect(aoBlockFor({ ...base, lowTier: true, phone: true }, 3e6)).toBe("software");
    expect(aoBlockFor({ ...base, triangles: 4e6 }, 3e6)).toBe("triangles");
  });
});
