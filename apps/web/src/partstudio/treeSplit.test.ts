import { describe, expect, it } from "vitest";
import { BODIES_HEIGHT, clampBodiesHeight, keyBodiesHeight } from "./treeSplit";

describe("clampBodiesHeight", () => {
  it("keeps Bodies between the floor and the room Features needs", () => {
    expect(clampBodiesHeight(40, 400)).toBe(BODIES_HEIGHT.min);
    expect(clampBodiesHeight(300, 400)).toBe(400 - BODIES_HEIGHT.minFeatures);
    expect(clampBodiesHeight(168, 400)).toBe(168);
  });
});

describe("keyBodiesHeight", () => {
  it("moves the splitter with arrows and jumps with Home and End", () => {
    expect(keyBodiesHeight("ArrowUp", false, 168, 400)).toBe(152);
    expect(keyBodiesHeight("ArrowDown", true, 168, 400)).toBe(232);
    expect(keyBodiesHeight("Home", false, 168, 400)).toBe(BODIES_HEIGHT.min);
    expect(keyBodiesHeight("End", false, 168, 400)).toBe(400 - BODIES_HEIGHT.minFeatures);
    expect(keyBodiesHeight("ArrowLeft", false, 168, 400)).toBeNull();
  });
});
