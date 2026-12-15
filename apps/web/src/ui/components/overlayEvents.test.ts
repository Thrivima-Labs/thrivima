import { describe, expect, it, vi } from "vitest";
import { stop } from "./overlayEvents";

const event = (state: string | null) => {
  const stopPropagation = vi.fn();
  const currentTarget = { getAttribute: (n: string) => (n === "data-state" ? state : null) } as unknown as EventTarget & Element;
  return { e: { currentTarget, stopPropagation }, stopPropagation };
};

describe("overlay event containment", () => {
  it("keeps keys and clicks inside an open overlay", () => {
    const { e, stopPropagation } = event("open");
    stop(e);
    expect(stopPropagation).toHaveBeenCalledOnce();
  });

  it("keeps them inside an overlay without a state too", () => {
    const { e, stopPropagation } = event(null);
    stop(e);
    expect(stopPropagation).toHaveBeenCalledOnce();
  });

  it("lets a key through while the overlay plays its closing animation (Esc, then Ctrl+K at once)", () => {
    const { e, stopPropagation } = event("closed");
    stop(e);
    expect(stopPropagation).not.toHaveBeenCalled();
  });
});
