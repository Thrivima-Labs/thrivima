import { describe, expect, it } from "vitest";
import { guestModeEnabled } from "./guest";

describe("guest mode feature flag", () => {
  it("is on unless a build turns it off", () => {
    expect(guestModeEnabled(undefined, null)).toBe(true);
    expect(guestModeEnabled("", null)).toBe(true);
    expect(guestModeEnabled("on", null)).toBe(true);
    for (const off of ["off", "0", "false", "no", " OFF "]) expect(guestModeEnabled(off, null)).toBe(false);
  });

  it("lets one browser override the build, either way", () => {
    expect(guestModeEnabled("off", "on")).toBe(true);
    expect(guestModeEnabled(undefined, "off")).toBe(false);
    expect(guestModeEnabled("off", "")).toBe(false);
  });
});
