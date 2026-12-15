import { describe, expect, it } from "vitest";
import { focusViewport, getActiveViewport, mountViewport, unmountViewport } from "./active";
import type { ViewportHandle } from "./types";

const handle = (name: string) => ({ name }) as unknown as ViewportHandle;

describe("getActiveViewport", () => {
  it("follows mounting, focus and unmounting", () => {
    expect(getActiveViewport()).toBeNull();
    const studio = handle("studio");
    const diff = handle("diff");
    mountViewport(studio);
    expect(getActiveViewport()).toBe(studio);
    // A view that opens over the tab does not take over until it is used.
    mountViewport(diff);
    expect(getActiveViewport()).toBe(studio);
    focusViewport(diff);
    expect(getActiveViewport()).toBe(diff);
    // Closing it hands back to the view used before.
    unmountViewport(diff);
    expect(getActiveViewport()).toBe(studio);
    unmountViewport(studio);
    expect(getActiveViewport()).toBeNull();
  });
  it("survives React's mount, unmount, mount in StrictMode", () => {
    const v = handle("v");
    mountViewport(v);
    unmountViewport(v);
    mountViewport(v);
    mountViewport(v);
    expect(getActiveViewport()).toBe(v);
    unmountViewport(v);
    expect(getActiveViewport()).toBeNull();
  });
  it("ignores focus from a view that is not mounted", () => {
    focusViewport(handle("ghost"));
    expect(getActiveViewport()).toBeNull();
  });
});
