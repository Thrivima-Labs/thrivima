import { describe, expect, it } from "vitest";
import { focusIsLost, focusIsTaken } from "./focusReturn";

describe("focusIsLost", () => {
  const body = { isConnected: true };
  it("is lost on <body>, nowhere, or on an element that left the page", () => {
    expect(focusIsLost(null, body)).toBe(true);
    expect(focusIsLost(body, body)).toBe(true);
    expect(focusIsLost({ isConnected: false }, body)).toBe(true);
  });
  it("is kept by a field or dialog that took it", () => {
    expect(focusIsLost({ isConnected: true }, body)).toBe(false);
  });
});

describe("focusIsTaken", () => {
  const el = (match: boolean) => ({ closest: () => (match ? {} : null) });
  it("keeps focus a dialog or field took", () => {
    expect(focusIsTaken(el(true))).toBe(true);
    expect(focusIsTaken(el(false))).toBe(false);
    expect(focusIsTaken(null)).toBe(false);
  });
});
