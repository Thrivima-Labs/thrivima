import { describe, expect, it } from "vitest";
import { SegmentBuffer } from "./segments";

describe("SegmentBuffer", () => {
  it("writes polylines as segments with running distances, and draws only what was written", () => {
    const b = new SegmentBuffer();
    b.begin();
    b.polyline([0, 0, 0, 3, 0, 0, 3, 4, 0]);
    b.polyline([0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1], true);
    b.commit();
    expect(b.count).toBe(2 + 4);
    expect(b.geometry.instanceCount).toBe(6);
    const start = b.geometry.getAttribute("instanceDistanceStart");
    const end = b.geometry.getAttribute("instanceDistanceEnd");
    // The open polyline runs 0-3-7; the closed square starts again at 0.
    expect([start.getX(0), end.getX(0), start.getX(1), end.getX(1)]).toEqual([0, 3, 3, 7]);
    expect([start.getX(2), end.getX(5)]).toEqual([0, 4]);
  });
  it("grows its buffers as needed and keeps them for the next, smaller set", () => {
    const b = new SegmentBuffer();
    const pts = Array.from({ length: 300 }, (_, i) => [i, 0, 0]).flat();
    b.begin();
    b.polyline(pts);
    b.commit();
    expect(b.geometry.instanceCount).toBe(299);
    const attr = b.geometry.getAttribute("instanceStart");
    b.begin();
    b.polyline([0, 0, 0, 1, 0, 0]);
    b.commit();
    expect(b.geometry.instanceCount).toBe(1);
    // Rewritten in place: the same attribute, no new allocation.
    expect(b.geometry.getAttribute("instanceStart")).toBe(attr);
  });
});
