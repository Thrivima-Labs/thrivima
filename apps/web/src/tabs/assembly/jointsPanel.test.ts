import { describe, expect, it } from "vitest";
import { jointRange, limitText } from "./JointsPanel";

describe("joint sliders (F23)", () => {
  it("spans the limits, or a turn / ±100 mm without them", () => {
    expect(jointRange({ rotation: true, min: -110, max: 110 })).toEqual([-110, 110]);
    expect(jointRange({ rotation: true, min: null, max: 30 })).toEqual([-180, 30]);
    expect(jointRange({ rotation: false, min: null, max: null })).toEqual([-100, 100]);
  });
  it("says the limits in words", () => {
    expect(limitText({ rotation: true, min: -110, max: 110 })).toBe("−110° to 110°");
    expect(limitText({ rotation: false, min: 0, max: null })).toBe("From 0 mm");
    expect(limitText({ rotation: true, min: null, max: null })).toBe("No limits");
  });
});
