import { describe, expect, it } from "vitest";
import { decodeSegment } from "./uri";

describe("decodeSegment (7.6)", () => {
  it("decodes valid percent-encoded segments", () => {
    expect(decodeSegment("feature%2Fx")).toBe("feature/x");
    expect(decodeSegment("tool%3Asketch")).toBe("tool:sketch");
    expect(decodeSegment("plain")).toBe("plain");
  });

  it("returns malformed percent-encoding as-is instead of throwing URIError", () => {
    expect(() => decodeSegment("%E0%A4%A")).not.toThrow();
    expect(decodeSegment("%E0%A4%A")).toBe("%E0%A4%A");
    expect(decodeSegment("%ZZ")).toBe("%ZZ");
    expect(decodeSegment("%")).toBe("%");
    expect(decodeSegment("topic%2")).toBe("topic%2");
  });
});
