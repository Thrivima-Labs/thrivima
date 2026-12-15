import { describe, expect, it } from "vitest";
import { nameMatches } from "../../learn/coach";
import { isRailTarget, railPanel, railStandIn } from "./railStandIn";

const PANELS = [
  { id: "assistant", label: "Assistant" },
  { id: "variables", label: "Variables" },
  { id: "versions", label: "Versions & history" },
  { id: "dfm", label: "Manufacturability" },
];

describe("lesson targets on a phone, which has no dock rail", () => {
  it("knows a rail button target from the others", () => {
    expect(isRailTarget({ selector: "[data-dock-button]", name: "Variables" })).toBe(true);
    expect(isRailTarget({ selector: '[data-dock-panel="variables"]' })).toBe(false);
    expect(isRailTarget({ selector: "button", name: /^Check manufacturability/ })).toBe(false);
  });

  it("finds the panel a rail target names, by the lessons' own name rule", () => {
    expect(railPanel({ selector: "[data-dock-button]", name: "Variables" }, PANELS, nameMatches)?.id).toBe("variables");
    expect(railPanel({ selector: "[data-dock-button]", name: /Versions/ }, PANELS, nameMatches)?.id).toBe("versions");
    expect(railPanel({ selector: "[data-dock-button]", name: /Design checks|Manufacturability|DFM/i }, PANELS, nameMatches)?.id).toBe("dfm");
    // Not registered here (another element's panel), or not a rail target at all.
    expect(railPanel({ selector: "[data-dock-button]", name: "Analysis" }, PANELS, nameMatches)).toBeNull();
    expect(railPanel({ selector: "button", name: "Variables" }, PANELS, nameMatches)).toBeNull();
  });

  it("points at the chat bar for the Assistant and at Tools for every other panel", () => {
    expect(railStandIn("assistant")).toMatchObject({ name: "Show chat" });
    expect(railStandIn("variables")).toMatchObject({ selector: ".phone-chat button.phone-chat-tools", name: "Tools" });
  });
});
