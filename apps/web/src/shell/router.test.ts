import { afterEach, describe, expect, it, vi } from "vitest";
import { isServerOnlyPath, navigateHash } from "./router";

describe("shell router", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("identifies server-only paths that must bypass an active Guest session", () => {
    expect(isServerOnlyPath("/reset-password")).toBe(true);
    expect(isServerOnlyPath("/")).toBe(false);
    expect(isServerOnlyPath("/contact")).toBe(false);
  });

  it("updates window.location.hash via navigateHash", () => {
    const replaceState = vi.fn();
    const dispatchEvent = vi.fn();
    const loc = { pathname: "/", hash: "" };
    vi.stubGlobal("window", {
      location: loc,
      history: { replaceState },
      dispatchEvent,
    });

    navigateHash("account/tokens");
    expect(replaceState).not.toHaveBeenCalled();
    expect(loc.hash).toBe("#/account/tokens");
  });
});
