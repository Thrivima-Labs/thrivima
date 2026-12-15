import { describe, expect, it } from "vitest";
import { forcedSelector } from "./ForceState";

describe("forcedSelector", () => {
  it("swaps state pseudo-classes for attributes", () => {
    expect(forcedSelector(".a:hover")).toBe(".a[data-force-hover]");
    expect(forcedSelector(".a:active:not(:disabled)")).toBe(".a[data-force-active]:not(:disabled)");
    expect(forcedSelector(":focus-visible")).toBe("[data-force-focus]");
    expect(forcedSelector(".w:focus-within .x")).toBe(".w[data-force-focus-within] .x");
    expect(forcedSelector(".x:focus")).toBe(".x[data-force-focus]");
  });

  it("reaches into :has() and :is(), which keep their meaning", () => {
    expect(forcedSelector(".f:has(> .i:focus-visible)")).toBe(".f:has(> .i[data-force-focus])");
    expect(forcedSelector(":is(.a, .b):hover")).toBe(":is(.a, .b)[data-force-hover]");
  });

  it("leaves pseudo-classes inside :not() alone, since swapping them would invert the rule", () => {
    expect(forcedSelector(".i[data-highlighted]:not(:focus-visible)")).toBeNull();
    expect(forcedSelector(".a:hover:not(:focus-visible)")).toBe(".a[data-force-hover]:not(:focus-visible)");
    expect(forcedSelector(".a:not(.b:hover) .c:hover")).toBe(".a:not(.b:hover) .c[data-force-hover]");
  });

  it("ignores selectors without state pseudo-classes and pseudo-elements", () => {
    expect(forcedSelector(".a::placeholder")).toBeNull();
    expect(forcedSelector(".a:hovered-thing")).toBeNull();
    expect(forcedSelector(".a")).toBeNull();
  });
});
