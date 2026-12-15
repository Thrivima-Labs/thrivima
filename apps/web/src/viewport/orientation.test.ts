import { describe, expect, it } from "vitest";
import { VIEWS } from "./navigation";
import { facetWords, orientationOf, parseOrientationInput } from "./orientation";

describe("orientationOf", () => {
  it("reads the isometric home view as Iso 35° / 45°", () => {
    const o = orientationOf(...VIEWS.iso);
    expect(o.readout).toBe("Iso 35° / 45°");
    expect(o.words).toBe("top-front-right");
    expect(o.exact).toBe(true);
  });

  it("names the six face views and measures azimuth from the front, positive to the right", () => {
    const read = (v: keyof typeof VIEWS) => orientationOf(...VIEWS[v]).readout;
    expect(read("front")).toBe("Front 0° / 0°");
    expect(read("right")).toBe("Right 0° / 90°");
    expect(read("back")).toBe("Back 0° / 180°");
    expect(read("left")).toBe("Left 0° / -90°");
    expect(read("top")).toBe("Top 90° / 0°");
    expect(read("bottom")).toBe("Bottom -90° / 0°");
  });

  it("is Free between standard views, and still says which faces are in sight", () => {
    const o = orientationOf(-Math.PI / 2 + 0.3, Math.PI / 2 - 0.2);
    expect(o.name).toBe("Free");
    expect(o.exact).toBe(false);
    expect(o.readout).toBe("Free 11° / 17°");
    expect(o.words).toBe("front");
  });

  it("puts the vertical face first, then front or back, then the side", () => {
    expect(facetWords([1, -1, 1])).toEqual(["top", "front", "right"]);
    expect(facetWords([-1, 1, -1])).toEqual(["bottom", "back", "left"]);
    expect(facetWords([1, -1, 0])).toEqual(["front", "right"]);
    expect(orientationOf(-Math.PI / 4, Math.PI / 2).name).toBe("Front right");
  });

  it("never prints a negative zero", () => {
    expect(orientationOf(-Math.PI / 2 - 0.004, Math.PI / 2 + 0.004).readout).toBe("Front 0° / 0°");
  });
});

describe("parseOrientationInput", () => {
  it("parses elevation and azimuth and round-trips through orientationOf", () => {
    const parsed = parseOrientationInput("35 / 45");
    expect(parsed).not.toBeNull();
    const o = orientationOf(parsed!.theta, parsed!.phi);
    expect(o.elevation).toBe(35);
    expect(o.azimuth).toBe(45);
  });

  it("accepts degree signs, commas, and spaces", () => {
    const p1 = parseOrientationInput("30°, -90°");
    expect(p1).not.toBeNull();
    expect(orientationOf(p1!.theta, p1!.phi)).toMatchObject({ elevation: 30, azimuth: -90 });
    expect(parseOrientationInput("not angles")).toBeNull();
    expect(parseOrientationInput("45")).toBeNull();
  });
});
