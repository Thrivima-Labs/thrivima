import { describe, expect, it } from "vitest";
import { settleSnap, SHEET_PEEK_PX, snapHeights } from "./BottomSheet";

describe("BottomSheet snaps (mobile pass)", () => {
  it("peek is a fixed strip, half and full share the room", () => {
    expect(snapHeights(600)).toEqual({ peek: SHEET_PEEK_PX, half: 300, full: 600 });
    // A room smaller than peek: every snap is the whole room.
    expect(snapHeights(80)).toEqual({ peek: SHEET_PEEK_PX, half: SHEET_PEEK_PX, full: SHEET_PEEK_PX });
  });
  it("a slow release settles on the nearest height", () => {
    expect(settleSnap(130, 0, 600)).toBe("peek");
    expect(settleSnap(330, 0, 600)).toBe("half");
    expect(settleSnap(520, 0, 600)).toBe("full");
  });
  it("a flick goes to the next height in its direction", () => {
    expect(settleSnap(320, -1, 600)).toBe("full");
    expect(settleSnap(320, 1, 600)).toBe("half");
    expect(settleSnap(590, 1, 600)).toBe("half");
  });
  it("pulled well under peek, or flicked down from it, it dismisses", () => {
    expect(settleSnap(20, 0, 600)).toBe("dismiss");
    expect(settleSnap(110, 1, 600)).toBe("dismiss");
  });
});
