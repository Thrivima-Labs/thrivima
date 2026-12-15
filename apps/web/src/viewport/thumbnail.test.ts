import { describe, expect, it } from "vitest";
import { hasVisiblePixels, matte } from "./thumbnail";

const px = (...v: number[]) => new Uint8Array(v);

describe("matte", () => {
  it("keeps an opaque pixel as it is", () => {
    expect([...matte(px(200, 100, 50, 255), px(200, 100, 50, 255))]).toEqual([200, 100, 50, 255]);
  });
  it("makes the backdrop fully transparent", () => {
    expect(matte(px(0, 0, 0, 255), px(255, 255, 255, 255))[3]).toBe(0);
  });
  it("recovers a half-covered edge pixel's colour and coverage", () => {
    // A (120, 60, 30) pixel at 50% coverage over black and over white.
    const out = matte(px(60, 30, 15, 255), px(188, 158, 143, 255));
    expect(out[3]).toBe(127);
    expect(Math.abs(out[0] - 120)).toBeLessThanOrEqual(1);
    expect(Math.abs(out[1] - 60)).toBeLessThanOrEqual(1);
    expect(Math.abs(out[2] - 30)).toBeLessThanOrEqual(1);
  });
  it("turns a soft shadow into a dark, partly transparent pixel", () => {
    // 30% black shadow: over black stays 0, over white is 178.
    const out = matte(px(0, 0, 0, 255), px(178, 178, 178, 255));
    expect(out.slice(0, 3)).toEqual(px(0, 0, 0));
    expect(out[3]).toBe(77);
  });
});

describe("hasVisiblePixels", () => {
  it("rejects fully transparent blank captures", () => {
    const empty = new Uint8Array(40 * 40 * 4);
    expect(hasVisiblePixels(empty)).toBe(false);
  });
  it("accepts captures with visible model geometry", () => {
    const img = new Uint8Array(40 * 40 * 4);
    for (let i = 0; i < 30; i++) img[i * 4 + 3] = 255;
    expect(hasVisiblePixels(img)).toBe(true);
  });
});
