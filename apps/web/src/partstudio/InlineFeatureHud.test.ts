import { describe, expect, it } from "vitest";
import { supportsInlineHud } from "./InlineFeatureHud";

describe("InlineFeatureHud support", () => {
  it("enables quick HUD for extrude, fillet, chamfer, shell and drilled holes", () => {
    expect(supportsInlineHud("extrude")).toBe(true);
    expect(supportsInlineHud("fillet")).toBe(true);
    expect(supportsInlineHud("chamfer")).toBe(true);
    expect(supportsInlineHud("shell")).toBe(true);
    expect(supportsInlineHud("hole", { type: { t: "choice", v: "drilled" } })).toBe(true);
  });

  it("disables quick HUD for non-drilled holes whose diameter param is ignored", () => {
    expect(supportsInlineHud("hole", { type: { t: "choice", v: "clearance" } })).toBe(false);
    expect(supportsInlineHud("hole", { type: { t: "choice", v: "tapped" } })).toBe(false);
    expect(supportsInlineHud("hole", { type: { t: "choice", v: "tapered_tapped" } })).toBe(false);
    expect(supportsInlineHud("hole", {})).toBe(false);
  });
});
