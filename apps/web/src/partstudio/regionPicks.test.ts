import { describe, expect, it } from "vitest";
import { regionSketch, regionsInPlay, soleProfile } from "./regionPicks";
import type { Region } from "./sketch/sketchModel";

const reg = (id: string, area: number, holes = 0): Region => ({ id, outer: { segs: [] }, holes: Array.from({ length: holes }, () => ({ segs: [] })), area, inside: [0, 0] });

describe("regionsInPlay", () => {
  // Newest sketch first, as the profile list offers them.
  const all = ["region:s3:a", "region:s2:a", "region:s2:b", "region:s2:c", "region:s1:a", "region:s1:b"];
  it("only the regions of the sketch(es) already chosen", () => {
    expect(regionsInPlay(all, ["region:s2:b"], "s3").refs).toEqual(["region:s2:a", "region:s2:b", "region:s2:c"]);
    expect(regionsInPlay(all, ["region:s1:a", "region:s3:a"], null).refs).toEqual(["region:s3:a", "region:s1:a", "region:s1:b"]);
  });
  it("nothing chosen: the sketch just finished, else the newest one listed", () => {
    expect(regionsInPlay(all, [], "s2").sketches).toEqual(["s2"]);
    expect(regionsInPlay(all, [], null).refs).toEqual(["region:s3:a"]);
    expect(regionsInPlay(all, [], "gone").refs).toEqual(["region:s3:a"]);
  });
  it("a face the field holds stays; faces are not ticked in bulk", () => {
    expect(regionsInPlay([...all, "face:ex1.top"], ["face:ex1.top", "region:s1:b"], null).refs).toEqual(["face:ex1.top", "region:s1:a", "region:s1:b"]);
  });
  it("reads sketch ids with colons", () => {
    expect(regionSketch("region:a:b:c")).toBe("a:b");
    expect(regionSketch("face:x")).toBeNull();
  });
});

describe("soleProfile", () => {
  it("the only region", () => {
    expect(soleProfile([reg("r", 100)])?.id).toBe("r");
    expect(soleProfile([])).toBeNull();
  });
  it("a plate with holes: the plate, not the holes' disks", () => {
    expect(soleProfile([reg("d1", 3), reg("plate", 100, 2), reg("d2", 3)])?.id).toBe("plate");
  });
  it("a tube or a box wall: the wall, though its bore has more area", () => {
    expect(soleProfile([reg("bore", 1590), reg("wall", 1237, 1)])?.id).toBe("wall");
  });
  it("separate or overlapping shapes are the user's choice", () => {
    expect(soleProfile([reg("a", 100), reg("b", 30)])).toBeNull();
    expect(soleProfile([reg("a", 100, 1), reg("d", 3), reg("far", 20)])).toBeNull();
  });
});
