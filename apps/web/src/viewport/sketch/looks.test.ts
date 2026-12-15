import { describe, expect, it } from "vitest";
import { curveLook, lookKey, OVERLAY_STYLES, pointLook, POINT_FILLED, POINT_RING, REGION_LOOK } from "./looks";

describe("sketch looks (plan §3.11)", () => {
  it("match the curve table", () => {
    expect(curveLook("under")).toMatchObject({ token: "--sk-under", width: 2, opacity: 1, dashed: false });
    expect(curveLook("full")).toMatchObject({ token: "--sk-full", width: 2 });
    expect(curveLook("over")).toMatchObject({ token: "--sk-over", width: 2 });
    expect(curveLook("construction")).toMatchObject({ token: "--sk-construction", width: 1.25, dashed: true });
    expect(curveLook("reference")).toMatchObject({ token: "--sk-reference", width: 1.5 });
    expect(curveLook("preview")).toMatchObject({ token: "--sk-under", width: 1.5, opacity: 0.85 });
    expect(curveLook("guide")).toMatchObject({ token: "--sk-guide", width: 1, dashed: true });
    expect(curveLook("trim-remove")).toMatchObject({ token: "--danger", width: 3 });
    expect(curveLook("passive")).toMatchObject({ token: "--sk-full", width: 1.25, opacity: 0.6 });
  });

  it("turn hover and selection solid, 3 px and amber; errors red", () => {
    expect(curveLook("construction", "hover")).toMatchObject({ token: "--preselect", width: 3, dashed: false });
    expect(curveLook("under", "selected")).toMatchObject({ token: "--select", width: 3 });
    expect(curveLook("construction", "error")).toMatchObject({ token: "--danger", dashed: true, width: 1.25 });
  });

  it("keep a preview apart from committed and selected geometry (UX-E)", () => {
    const keys = new Set([curveLook("preview"), curveLook("under"), curveLook("full"), curveLook("under", "selected")].map(lookKey));
    expect(keys.size).toBe(4);
    expect(curveLook("preview").halo).toBe(false);
    expect(curveLook("under").halo).toBe(true);
    expect([...OVERLAY_STYLES].sort()).toEqual(["axis", "guide", "preview", "trim-remove"]);
  });

  it("dim passive sketches, halos included", () => {
    expect(curveLook("full", "normal", true)).toMatchObject({ width: 1.25, opacity: 0.6, halo: true });
    expect(curveLook("construction", "normal", true)).toMatchObject({ width: 1.25, opacity: 0.6, dashed: true });
    expect(curveLook("passive", "normal", true)).toMatchObject({ width: 1.25, opacity: 0.6 });
    expect(curveLook("passive", "selected", true)).toMatchObject({ token: "--select", width: 2, opacity: 1, halo: true });
  });

  it("keep a finished sketch no feature uses yet (ready) at full strength in the sketch colour", () => {
    expect(curveLook("ready", "normal", true)).toMatchObject({ token: "--sk-ready", width: 1.75, opacity: 1, halo: true, dashed: false });
    expect(curveLook("ready", "hover", true)).toMatchObject({ token: "--preselect", width: 2, opacity: 1 });
    expect(lookKey(curveLook("ready", "normal", true))).not.toBe(lookKey(curveLook("passive", "normal", true)));
  });

  it("make points round markers: free hollow, constrained filled, bigger when highlighted", () => {
    expect(pointLook("free")).toEqual({ token: "--sk-under", size: 8, shape: POINT_RING });
    expect(pointLook("constrained")).toEqual({ token: "--sk-full", size: 8, shape: POINT_FILLED });
    expect(pointLook("reference")).toEqual({ token: "--sk-reference", size: 8, shape: POINT_FILLED });
    expect(pointLook("snap-target")).toEqual({ token: "--preselect", size: 12, shape: POINT_RING });
    expect(pointLook("snap-active")).toEqual({ token: "--select", size: 12, shape: POINT_FILLED });
    expect(pointLook("free", "hover")).toMatchObject({ token: "--preselect", size: 10 });
    expect(pointLook("constrained", "selected")).toMatchObject({ token: "--select", size: 10 });
    expect(pointLook("constrained", "normal", true)).toEqual({ token: "--sk-full", size: 6, shape: POINT_FILLED });
  });

  it("fill regions per state", () => {
    expect(REGION_LOOK).toEqual({
      normal: { token: "--sk-under", opacity: 0.08 },
      hover: { token: "--sk-under", opacity: 0.16 },
      candidate: { token: "--preselect", opacity: 0.16 },
      selected: { token: "--select", opacity: 0.3 },
    });
  });
});
