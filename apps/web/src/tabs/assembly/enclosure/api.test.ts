import { describe, expect, it } from "vitest";
import { changed, DEFAULT_PARAMS, type EnclosureParams } from "./api";

describe("enclosure params diffing", () => {
  it("emits explicit default values when resetting from previously stored non-default params", () => {
    const stored: EnclosureParams = {
      ...DEFAULT_PARAMS,
      wall: 3.5,
      round_corners: true,
      vents: { count: 6, slot_width: 2, slot_length: 20, pitch: 5, along_x: true },
    };
    const reset: EnclosureParams = {
      ...stored,
      wall: DEFAULT_PARAMS.wall,
      round_corners: false,
      vents: null,
    };
    expect(changed(reset, stored)).toEqual({
      wall: DEFAULT_PARAMS.wall,
      round_corners: false,
      vents: null,
    });
  });

  it("still diffs against DEFAULT_PARAMS when no baseline is supplied", () => {
    expect(changed({ ...DEFAULT_PARAMS, round_corners: true })).toEqual({ round_corners: true });
    expect(changed(DEFAULT_PARAMS)).toEqual({});
  });
});
