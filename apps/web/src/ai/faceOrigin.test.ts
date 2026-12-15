import { describe, expect, it } from "vitest";
import { faceCentreOffset } from "./faceOrigin";

describe("assistant face sketches", () => {
  it("offsets positions from the face centre into the projected-origin frame", () => {
    const body = { faceInfo: [{ ref: "face:ex.end", type: "plane", start: 0, count: 0, origin: [30, 20, 10], normal: [0, 0, 1] }] } as never;
    expect(faceCentreOffset([body], "face:ex.end")).toEqual([30, 20]);
    expect(faceCentreOffset([body], "plane:top")).toBeNull();
    expect(faceCentreOffset([body], "face:gone")).toBeNull();
    // A face looking down keeps +X as its x (the kernel's rule), so its y is -Y.
    const under = { faceInfo: [{ ref: "face:ex.start", type: "plane", start: 0, count: 0, origin: [30, 20, 0], normal: [0, 0, -1] }] } as never;
    expect(faceCentreOffset([under], "face:ex.start")).toEqual([30, -20]);
  });
});
